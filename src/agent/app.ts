import { randomUUID } from "node:crypto";
import { appChannel } from "@/channels/app";
import { onOwnComputer, runAsOwner } from "@/server/auth";
import { defaultAgentDeps, drainQueue, settleDraft, WORK_BUDGET_MS, type AgentDeps } from "./runtime";
import { insertInbound, insertOutbound, withOwnerLock } from "./store";

/** Talking to the agent in the app (spec 0010 section 1): the same queue and turns as a text, answered in the message log. */

/** On the owner's own computer nothing cuts a run short, and a model running there can be slow. */
const OWN_COMPUTER = { turnMs: 5 * 60_000, callCapMs: 2 * 60_000 };

export const appDeps = (): AgentDeps => ({ ...defaultAgentDeps(appChannel), ...(onOwnComputer() ? OWN_COMPUTER : {}) });

/**
 * Take in what the owner wrote. `answer` is the slow part, to run after the page
 * has its response. `id` is the page's own, so a message sent again because its
 * response got lost is taken in once.
 */
export async function receiveInApp(deps: AgentDeps, userId: string, text: string, id: string = randomUUID()): Promise<{ answer: () => Promise<void> }> {
  await insertInbound({ userId, provider: appChannel.name, providerMessageId: id, body: text });
  return { answer: () => answerInApp(deps, userId) };
}

/** Answer what is waiting in the app, if anything. */
export async function answerInApp(deps: AgentDeps, userId: string): Promise<void> {
  await runAsOwner(userId, "channel", () => drainQueue(deps, userId, "", Date.now() + (deps.turnMs ?? WORK_BUDGET_MS)));
}

const pickingUp = new Set<string>();

/** Answer what was left waiting when the app closed or was cut off. Asked every second by an open page, so one at a time. */
export async function pickUpInApp(userId: string): Promise<void> {
  if (pickingUp.has(userId)) return;
  pickingUp.add(userId);
  await answerInApp(appDeps(), userId)
    .catch((err) => console.error("[agent] picking up a waiting message failed", err))
    .finally(() => pickingUp.delete(userId));
}

/** "I sent it" or "Skip" under a draft: the same as saying so, in turn with whatever the agent is doing. */
export async function settleInApp(deps: AgentDeps, userId: string, draftId: string, how: "approve" | "reject"): Promise<boolean> {
  const settled = await runAsOwner(userId, "channel", () =>
    withOwnerLock(userId, 10_000, async () => {
      const body = await settleDraft(userId, draftId, how, deps.now(), null);
      await insertOutbound({ userId, provider: appChannel.name, body, kind: "command" });
      return true;
    }),
  );
  return settled ?? false;
}
