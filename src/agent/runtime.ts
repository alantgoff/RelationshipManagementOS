import { inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentActions, agentTurns } from "@/db/schema";
import { appChannel } from "@/channels/app";
import type { ChannelAdapter, InboundMessage } from "@/channels/types";
import { onOwnComputer, runAsOwner } from "@/server/auth";
import { briefIsEmpty, composeBrief, gatherBriefData, renderBriefFallback } from "./brief";
import { HELP_TEXT, isTapbackShaped, parseCommand, type Command } from "./commands";
import { approveDraft, rejectDraft } from "./drafts";
import type { ChatRequest, ChatResult } from "./llm";
import { composeInboundText, defaultMediaDeps, MEDIA_BUDGET_MS, processMedia, storableMedia, type MediaDeps } from "./media";
import { ownerChat } from "./model";
import {
  answeredBy,
  deliveredOutboundBefore,
  findOwnerByPhone,
  getAgentPrefs,
  getBinding,
  insertInbound,
  lastAgentRun,
  markProcessed,
  markReady,
  pendingDrafts,
  readyUnprocessed,
  redeemBindingCode,
  updateAgentPrefs,
  withOwnerLock,
  type StoredMessage,
} from "./store";
import { MAX_TURN_INPUT_CHARS, maybeUpdateThreadSummary, runTurn, SEND_RESERVE_MS, sendOut } from "./turn";
import { explainLastTurn, undoLastTurn } from "./undo";

export { cleanReply, splitMessage } from "./text";
export { maybeUpdateThreadSummary, runTurn, type TurnInput, type TurnResult } from "./turn";

/* ───────────── Dependencies ───────────── */

export interface AgentDeps {
  adapter: ChannelAdapter;
  llm: (req: ChatRequest) => Promise<ChatResult>;
  media: MediaDeps;
  now: () => Date;
  /** Longest one model call may take, in a turn or beside it; a model on the owner's own computer is given longer. */
  callCapMs?: number;
  /**
   * Longest each message may take, however many came before it. Unset, a run's
   * messages share its deadline, because a server cuts the run itself short.
   */
  turnMs?: number;
  /** Our line in E.164; inbound messages addressed elsewhere are ignored. */
  lineNumber?: string;
  /**
   * Start a fresh run for an owner whose queue outlasted this run's budget
   * (see src/app/api/cron/drain). Without it, the tick picks them up.
   */
  handOff?: (userId: string) => Promise<void>;
}

export function defaultAgentDeps(adapter: ChannelAdapter): AgentDeps {
  return {
    adapter,
    llm: ownerChat,
    media: defaultMediaDeps(),
    now: () => new Date(),
    lineNumber: process.env.SENDBLUE_FROM_NUMBER || undefined,
    handOff: drainHandOffFromEnv(),
  };
}

/**
 * Hand-off over HTTP to this app's drain route, when it knows its public URL
 * (APP_URL, else Vercel's production domain) and the cron secret. Per-deployment
 * VERCEL_URL hosts sit behind Vercel's deployment protection, so they're used
 * only with a protection bypass secret. Redirects are refused, so the bearer
 * secret never follows one and a login page never counts as success. A
 * malformed base URL means no hand-off (the tick picks queues up), never a
 * throw: this runs for every webhook, tick and drain.
 */
export function drainHandOffFromEnv(env: NodeJS.ProcessEnv = process.env): AgentDeps["handOff"] {
  const secret = env.CRON_SECRET;
  const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const host = env.APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "") || (bypass && env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "");
  if (!secret || !host) return undefined;
  const url = drainUrl(host);
  if (!url) {
    if (!reportedBadHosts.has(host)) {
      reportedBadHosts.add(host);
      console.error(`[agent] queue hand-off disabled: APP_URL (or the Vercel URL) is not a valid http(s) URL: ${JSON.stringify(host)}`);
    }
    return undefined;
  }
  return async (userId) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
      },
      body: JSON.stringify({ userId }),
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status !== 202) throw new Error(`drain hand-off failed: ${res.status}`);
  };
}

/** Base URLs already reported as malformed, so a misconfiguration is logged once per process, not per request. */
const reportedBadHosts = new Set<string>();

function drainUrl(host: string): URL | null {
  try {
    const url = new URL("/api/cron/drain", host);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Real-clock budget for the work after a webhook responds. The webhook route's
 * maxDuration (60s) must stay above this, or the platform kills a turn midway.
 */
export const WORK_BUDGET_MS = 50_000;
/** Least time left for starting a model turn; less, and the message waits for the next run or tick. */
export const MIN_TURN_MS = 20_000;
/** Least time left for keeping the thread summary caught up after the queue is empty. */
const MIN_FOLD_MS = 8_000;

/* ───────────── Intake ───────────── */

export type ReceiveResult =
  | { status: "ignored"; reason: "unknown_sender" | "wrong_line" }
  | { status: "duplicate"; userId: string }
  | { status: "bound"; userId: string; work: () => Promise<void> }
  | { status: "accepted"; userId: string; messageId: string; work: () => Promise<void> };

/**
 * The fast, synchronous part of a webhook (HA-1..HA-4): allowlist, binding
 * codes, and an idempotent insert. Unknown senders cause no reply (HAC-4).
 * Returns `work` to run after the HTTP response.
 */
export async function receiveInbound(deps: AgentDeps, msg: InboundMessage): Promise<ReceiveResult> {
  if (deps.lineNumber && msg.to && msg.to !== deps.lineNumber) return { status: "ignored", reason: "wrong_line" };

  const owner = await findOwnerByPhone(msg.from);
  if (!owner) {
    const code = msg.text.trim();
    const userId = /^\d{6}$/.test(code) ? await redeemBindingCode(code, msg.from, deps.now()) : null;
    if (!userId) return { status: "ignored", reason: "unknown_sender" };
    await insertInbound({ userId, provider: deps.adapter.name, providerMessageId: msg.providerMessageId, body: msg.text, kind: "command", processed: true });
    return {
      status: "bound",
      userId,
      work: () =>
        sendOut(
          deps,
          userId,
          msg.from,
          "You're connected. Tell me what happened with people (\"coffee with Priya, send her the deck Friday\") or ask \"who's going cold?\". Say \"help\" for commands.",
          "command",
        ).then(() => undefined),
    };
  }

  const messageId = await insertInbound({
    userId: owner.userId,
    provider: deps.adapter.name,
    providerMessageId: msg.providerMessageId,
    body: msg.text,
    ready: msg.media.length === 0,
  });
  if (!messageId) return { status: "duplicate", userId: owner.userId };
  return {
    status: "accepted",
    userId: owner.userId,
    messageId,
    work: () => processInbound(deps, owner.userId, messageId, msg),
  };
}

/* ───────────── Processing ───────────── */

/**
 * The slow part, after the webhook has responded: read attachments, then work
 * through the owner's ready messages under a per-owner lock, so a burst of
 * texts is answered in order, in as few turns as possible, never in parallel.
 */
export async function processInbound(deps: AgentDeps, userId: string, messageId: string, msg: InboundMessage): Promise<void> {
  const deadline = Date.now() + WORK_BUDGET_MS;
  await runAsOwner(userId, "channel", async () => {
    if (msg.media.length) {
      const budget = Math.min(MEDIA_BUDGET_MS, deadline - Date.now() - MIN_TURN_MS);
      const media = await processMedia(msg.media, deps.media, budget);
      await markReady(messageId, composeInboundText(msg.text, media), storableMedia(media));
    }
    await drainQueue(deps, userId, msg.from, deadline);
  });
}

/** Drain one owner's queue in a fresh run (the hand-off route). */
export async function drainOwner(deps: AgentDeps, userId: string): Promise<void> {
  const binding = await getBinding(userId);
  if (!binding?.phone || !binding.verifiedAt) return;
  const phone = binding.phone;
  const deadline = Date.now() + WORK_BUDGET_MS;
  await runAsOwner(userId, "channel", () => drainQueue(deps, userId, phone, deadline));
}

/**
 * Answer ready messages until none are left or the budget runs low, then keep
 * the thread summary caught up. Whoever holds the owner's lock also picks up
 * its channel's messages that arrive meanwhile; a run that can't get the lock in
 * time leaves its message for the holder. A holder that ends with some still
 * queued hands them to a fresh run; failing that, the tick picks up a text, and
 * the Assistant page what was said there. A run that found nothing of its own to
 * answer hands on nothing of another channel's: with nobody to answer that (a
 * phone since disconnected), it would go round forever. Must be called inside
 * runAsOwner.
 */
export async function drainQueue(deps: AgentDeps, userId: string, to: string, deadline: number): Promise<void> {
  const emptied = await withOwnerLock(userId, deadline - Date.now() - MIN_TURN_MS, async () => {
    const attempted = new Set<string>();
    for (;;) {
      const ready = await readyUnprocessed(userId, deps.adapter.name);
      if (!ready.length || attempted.has(ready[0].id)) break;
      if (!(await processNext(deps, userId, to, ready, deps.turnMs ? Date.now() + deps.turnMs : deadline, attempted))) break;
    }
    const left = await readyUnprocessed(userId);
    const mine = left.some((m) => answeredBy(deps.adapter.name, m.provider));
    if (deps.handOff && (mine || (left.length && attempted.size))) {
      await deps.handOff(userId).catch((err) => console.error("[agent] hand-off failed; it will be picked up later", err));
    }
    return !mine;
  });
  // Queue empty: fold older conversation into the summary while there's time (HA-7), without holding up what comes next.
  const left = deps.callCapMs ?? deadline - Date.now();
  if (!emptied || left < MIN_FOLD_MS) return;
  await maybeUpdateThreadSummary(deps, userId, deps.now(), deps.callCapMs ?? Math.min(15_000, left - 2_000)).catch((err) => console.error("[agent] summary update failed", err));
}

/** How many of the agent's latest delivered messages (bubbles) a tapback may quote. */
const TAPBACK_LOOKBACK = 30;

/** What a message means as a command, given what the owner had seen when they sent it. */
async function commandFor(userId: string, m: StoredMessage): Promise<Command | null> {
  if (m.media.length) return null; // attachments always go to the model
  const [pending, run] = await Promise.all([pendingDrafts(userId), lastAgentRun(userId, m.createdAt)]);
  // Drafts created after this message (by a turn still catching up) aren't what it refers to.
  const drafts = pending.filter((d) => d.createdAt < m.createdAt).map((d) => ({ id: d.id, body: d.body }));
  // "Just shown" only when the agent's last run ended on a draft and showed no other one.
  const lastOut = run[0];
  const shownIds = new Set(run.filter((o) => o.kind === "draft" && o.refId).map((o) => o.refId));
  const shownDraft = lastOut?.kind === "draft" && lastOut.refId && shownIds.size === 1 ? (drafts.find((d) => d.id === lastOut.refId) ?? null) : null;
  const lastOutboundAsked = lastOut?.kind === "chat" && /\?\s*$/.test(lastOut.body);
  // A tapback is one only if it quotes something the agent sent (otherwise it's the owner's words).
  const recentOutbound = isTapbackShaped(m.body) ? await deliveredOutboundBefore(userId, m.createdAt, TAPBACK_LOOKBACK) : [];
  return parseCommand(m.body, { drafts, shownDraft, lastOutboundAsked, recentOutbound });
}

/** Handle the next unit of work: one command, or one run of consecutive chat messages. Returns false to stop. */
async function processNext(deps: AgentDeps, userId: string, to: string, ready: StoredMessage[], deadline: number, attempted: Set<string>): Promise<boolean> {
  // A turn already started for queued messages means a previous run was killed midway.
  // Checked across the whole queue: what counts as a command can change between runs.
  const readyIds = ready.map((m) => m.id);
  const prior = await getDb().select({ id: agentTurns.id, inbound: agentTurns.inboundMessageId }).from(agentTurns).where(inArray(agentTurns.inboundMessageId, readyIds));
  if (prior.length) {
    // Report the messages that killed run covered; later ones get a turn of their own.
    const covered = readyIds.slice(0, Math.max(...prior.map((t) => readyIds.indexOf(t.inbound!))) + 1);
    covered.forEach((id) => attempted.add(id));
    await reportInterrupted(deps, userId, to, covered, prior.map((t) => t.id), deadline);
    return true;
  }

  const first = ready[0];
  const command = await commandFor(userId, first);
  if (command) {
    attempted.add(first.id);
    // Commands run at most once: mark first, so a crash can't replay an undo. A brief changes
    // nothing and takes the model a while, so it is still waiting for its answer until it has one.
    const done = () => markProcessed([first.id], { kind: command.kind === "reaction" ? "reaction" : "command" });
    if (command.kind !== "brief") await done();
    try {
      const reply = await runCommand(deps, userId, first, command, deadline);
      if (reply !== null) await sendOut(deps, userId, to, reply, command.kind === "brief" ? "brief" : "command", deadline);
    } catch (err) {
      console.error("[agent] command failed", err);
      await sendOut(deps, userId, to, "Sorry, something broke on my side while doing that. Say \"why\" to see what I last changed.", "system", deadline).catch(() => {});
    }
    if (command.kind === "brief") await done();
    return true;
  }

  const run = [first];
  let chars = first.body.length;
  for (const m of ready.slice(1)) {
    // Keep one turn's input bounded, counting the newline turnInput joins them with; the rest is answered next.
    if (chars + 1 + m.body.length > MAX_TURN_INPUT_CHARS || (await commandFor(userId, m))) break;
    run.push(m);
    chars += 1 + m.body.length;
  }
  const ids = run.map((m) => m.id);
  ids.forEach((id) => attempted.add(id));
  if (Date.now() + MIN_TURN_MS > deadline) return false;
  try {
    const result = await runTurn(deps, { userId, messages: run, now: deps.now(), to, deadline });
    await markProcessed(ids, result.sent ? {} : { error: "reply not delivered" });
  } catch (err) {
    console.error("[agent] turn failed", err);
    await markProcessed(ids, { error: err instanceof Error ? err.message.slice(0, 500) : "error" });
    const started = await getDb().select({ id: agentTurns.id }).from(agentTurns).where(inArray(agentTurns.inboundMessageId, ids)).limit(1);
    const text = started.length
      ? "Sorry, something broke on my side and I may not have finished. Say \"why\" to see what I saved."
      : "Sorry, something broke on my side before I could start, so nothing was saved. Could you send that again?";
    await sendOut(deps, userId, to, text, "system", deadline).catch(() => {});
  }
  return true;
}

/** Tell the owner a turn was cut off, with what it had saved, instead of redoing (and duplicating) it. */
async function reportInterrupted(deps: AgentDeps, userId: string, to: string, ids: string[], turnIds: string[], deadline: number): Promise<void> {
  await markProcessed(ids, { error: "interrupted" });
  const actions = await getDb().select({ summary: agentActions.summary, ok: agentActions.ok, undo: agentActions.undo }).from(agentActions).where(inArray(agentActions.turnId, turnIds));
  const saved = actions.filter((a) => a.ok && a.undo).map((a) => a.summary);
  const text = saved.length
    ? `Sorry, I got cut off while handling your last message. Before that I saved: ${saved.join("; ")}. Tell me if anything's missing.`
    : "Sorry, I got cut off while handling your last message and nothing was saved. Could you send it again?";
  await sendOut(deps, userId, to, text, "system", deadline);
}

/* ───────────── Commands ───────────── */

/**
 * Resolve a draft on the owner's word (a reply, or a button in the app), as a
 * turn of its own so `undo` and `why` cover it. Returns what to tell them.
 */
export async function settleDraft(userId: string, draftId: string, how: "approve" | "reject", now: Date, messageId: string | null): Promise<string> {
  const done = await (how === "approve" ? approveDraft : rejectDraft)(userId, draftId, now);
  if (!done) return "That draft was already logged or discarded.";
  const [turn] = await getDb().insert(agentTurns).values({ userId, inboundMessageId: messageId, steps: 0 }).returning({ id: agentTurns.id });
  await getDb()
    .insert(agentActions)
    .values({ userId, turnId: turn.id, tool: `${how}_draft`, input: { draft_id: draftId }, ok: true, summary: done.summary, undo: done.undo as unknown as Record<string, unknown> });
  return done.text;
}

/** Do what a command asks. Returns the reply, or null when it needs none. */
async function runCommand(deps: AgentDeps, userId: string, m: StoredMessage, command: Command, deadline: number): Promise<string | null> {
  const now = deps.now();
  switch (command.kind) {
    case "reaction":
      return null;
    case "help":
      return HELP_TEXT;
    case "stop":
      await updateAgentPrefs(userId, { proactiveEnabled: false });
      return "Okay, I won't message you first until you say \"start\". You can still message me anytime.";
    case "start": {
      const prefs = await getAgentPrefs(userId);
      await updateAgentPrefs(userId, { proactiveEnabled: true, pausedUntil: null });
      // A hosted copy writes a brief only to a phone.
      const comes = deps.adapter.name !== appChannel.name || onOwnComputer() || (await getBinding(userId))?.verifiedAt;
      return comes ? `Back on. Your brief comes weekdays at ${prefs.briefTime}.` : "Back on. To get a brief on weekday mornings, connect your phone in Settings.";
    }
    case "pause": {
      const until = new Date(now.getTime() + command.minutes * 60_000);
      await updateAgentPrefs(userId, { pausedUntil: until });
      const label = command.minutes < 120 ? `${command.minutes} minutes` : command.minutes < 2880 ? `${Math.round(command.minutes / 60)} hours` : `${Math.round(command.minutes / 1440)} days`;
      return `Paused for ${label}. I won't message you first until then; say "start" to resume early.`;
    }
    case "undo":
      return undoLastTurn(userId);
    case "why":
      return explainLastTurn(userId);
    case "brief": {
      const prefs = await getAgentPrefs(userId);
      const data = await gatherBriefData(userId, now, prefs.timezone);
      if (briefIsEmpty(data)) return "Nothing due and nobody going cold. Enjoy the quiet.";
      const timeoutMs = deps.callCapMs ?? Math.min(30_000, deadline - Date.now() - SEND_RESERVE_MS);
      return timeoutMs < 3_000 ? renderBriefFallback(data) : (await composeBrief(deps.llm, data, timeoutMs)).text;
    }
    case "approve":
    case "reject":
      return settleDraft(userId, command.draftId, command.kind, now, m.id);
  }
}
