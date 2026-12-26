import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCommand } from "@/agent/commands";
import type { ChatMessage } from "@/agent/llm";
import { splitMessage } from "@/agent/runtime";
import { createBindingCode, NOT_DELIVERED, RESENT } from "@/agent/store";
import { runBriefTick } from "@/agent/tick";
import { executeToolCall, shortId } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentActions, agentTurns, channelMessages, interactions, pendingActions } from "@/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { actAs, resetDb, teardownDb } from "./helpers";
import { FakeLine, makeDeps, say, scriptedModel, text, toolCall } from "./agent-harness";

/**
 * When a bare 👍 / "sent" / tapback resolves a draft by code, and when it goes
 * to the model instead: "just shown" means the agent's last run showed exactly
 * one draft (reactions in between don't change that, re-sent rows count),
 * tapbacks match the bubble a long draft was split into, shared openings are
 * ambiguous, and a killed run is reported (not redone) even when what its
 * messages mean has changed since.
 */

const OWNER = "owner-shown-draft";
const NY = "America/New_York";
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const LEO_BODY = "Subject: Acme\nHey Leo, want to co-invest in Acme's seed?";
const PRIYA_BODY = "Hi Priya, sending the Fund I deck now. Thoughts welcome!";
const LEO_ASK = "Drafted an email to Leo about Acme. Tap 👍 once you've sent it.";
const PRIYA_ASK = "Drafted an email to Priya. Tap 👍 once you've sent it.";
const DECK_BODY = "Subject: Deck\nHi Priya, here's the Fund I deck.";
/** What the tick returns at 11am, after the brief window, with nothing else to do. */
const TICK = { userId: OWNER, sent: false, skipped: "window_passed" };
const SAVED_COFFEE = "Sorry, I got cut off while handling your last message. Before that I saved: Logged meeting with Priya Patel: Coffee at Blue Bottle. Tell me if anything's missing.";

/** About 1500 characters: sent as two bubbles, the second opening mid-paragraph. */
const LONG_BODY = [
  "Subject: Fund I close",
  "Hi Priya,",
  "",
  [
    "Thanks again for making time last week to walk through the Fund I strategy with me.",
    "I wanted to follow up with a fuller picture before your investment committee meets on the first of the month.",
    "We have now closed on eighteen million of our twenty-five million target, with two anchor LPs committed in writing.",
    "The portfolio construction model assumes thirty initial checks at the pre-seed and seed stages, with half the fund held in reserve.",
    "Our first six investments are tracking well, and two of them have already raised follow-on rounds at higher valuations.",
    "Acme, the logistics software company we led last spring, tripled revenue over the past three quarters.",
    "Beacon Health signed its second hospital system and is now hiring its first enterprise sales lead.",
    "We expect to call roughly twenty percent of commitments in the first year and the balance over the following three.",
    "Management fees step down after the investment period, and carry is twenty percent with a standard European waterfall.",
    "I am happy to share the full data room, including the draft LPA, the side letter template, and our reference list.",
    "If it helps your committee, I can also join a short call to answer questions directly.",
    "Several of our existing LPs have offered to speak with you about how we report and how we handle conflicts.",
    "We are targeting a final close at the end of the quarter, so timing on your side would be very helpful to understand.",
    "Please let me know what else you need from me.",
  ].join(" "),
  "",
  "Best,",
  "Sam",
].join("\n");

type Step = Parameters<typeof scriptedModel>[0][number];
interface Ids {
  leo: string;
  priya: string;
}

/** A line that records every send attempt, failed or not. */
class CountingLine extends FakeLine {
  tried: string[] = [];
  override async sendText(to: string, body: string) {
    this.tried.push(body);
    return super.sendText(to, body);
  }
}

async function setup(script: (p: Ids) => Step[], line: FakeLine = new FakeLine()) {
  actAs(OWNER);
  await updateSettings({ timezone: NY, defaultCadences: {} });
  const priya = await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], company: "Halcyon" });
  const leo = await createPerson({ fullName: "Leo Park", roles: ["co_investor"], email: "leo@northstar.vc" });
  const ids = { leo: leo.id, priya: priya.id };
  const model = scriptedModel(script(ids));
  const deps = makeDeps(line, model.llm);
  const { code } = await createBindingCode(OWNER, "test", deps.now());
  expect((await text(deps, code)).status).toBe("bound");
  line.sent = [];
  if (line instanceof CountingLine) line.tried = [];
  return { ...ids, line, model, deps };
}

const draft = (personId: string, channel: string, body: string) =>
  toolCall("draft_message", { person_id: shortId(personId), channel, intent: "Follow up", body });
/** One assistant message carrying several tool calls. */
const calls = (...msgs: ChatMessage[]): ChatMessage => ({ role: "assistant", content: null, tool_calls: msgs.flatMap((m) => m.tool_calls ?? []) });

/** Draft status keyed by the person it's for. */
async function statuses(): Promise<Record<string, string>> {
  const rows = await getDb().select({ personId: pendingActions.personId, status: pendingActions.status }).from(pendingActions);
  return Object.fromEntries(rows.map((r) => [r.personId, r.status]));
}

async function draftId(personId: string): Promise<string> {
  const [row] = await getDb().select({ id: pendingActions.id }).from(pendingActions).where(eq(pendingActions.personId, personId));
  return row.id;
}

const interactionCount = async () => (await getDb().select({ id: interactions.id }).from(interactions)).length;

async function lastInbound() {
  const rows = await getDb().select().from(channelMessages).where(eq(channelMessages.direction, "in")).orderBy(asc(channelMessages.createdAt));
  return rows.at(-1)!;
}

/** Outbound rows after the welcome message, oldest first, decrypted. */
async function outbound() {
  const rows = await getDb().select().from(channelMessages).where(eq(channelMessages.direction, "out")).orderBy(asc(channelMessages.createdAt), asc(channelMessages.id));
  return rows.slice(1).map((r) => ({ body: decrypt(r.bodyEnc), kind: r.kind, error: r.error, refId: r.refId, providerMessageId: r.providerMessageId, createdAt: r.createdAt }));
}

/** The text the owner sent, as the model saw it on request `i` (after the context block). */
const ownerTextSeen = (model: ReturnType<typeof scriptedModel>, i: number) => String(model.requests[i].messages.at(-1)?.content).split("</context>\n\n")[1];

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(teardownDb);

describe("a turn that showed two drafts", () => {
  it.each(["👍", "sent"])("a bare %s goes to the model and leaves both drafts pending", async (word) => {
    const ASK = "Which one did you send: the email to Leo or the iMessage to Priya?";
    const { leo, priya, line, model, deps } = await setup((p) => [
      calls(draft(p.leo, "email", LEO_BODY), draft(p.priya, "imessage", PRIYA_BODY)),
      say("Drafted notes to Leo and Priya."),
      say(ASK),
    ]);
    await text(deps, "Draft a note to Leo about Acme and send Priya the deck");
    expect(line.texts()).toEqual(["Drafted notes to Leo and Priya.", LEO_BODY, PRIYA_BODY]);
    // One run: the reply, then each draft tied to its pending row; Priya's was the last thing shown.
    expect((await outbound()).map((o) => [o.kind, o.refId, o.error])).toEqual([
      ["chat", null, null],
      ["draft", await draftId(leo), null],
      ["draft", await draftId(priya), null],
    ]);

    await text(deps, word);
    expect(model.requests).toHaveLength(3);
    expect(ownerTextSeen(model, 2)).toBe(word);
    expect(String(model.requests[2].messages.at(-1)?.content)).toContain("Drafts waiting for the owner to send");
    expect(line.texts().at(-1)).toBe(ASK);
    expect(await statuses()).toEqual({ [leo]: "pending", [priya]: "pending" });
    expect(await interactionCount()).toBe(0);
    expect(await getDb().select().from(agentActions).where(eq(agentActions.tool, "approve_draft"))).toHaveLength(0);
    expect((await lastInbound()).kind).toBe("chat");
  });
});

describe("reactions don't break 'just shown'", () => {
  it.each([
    ["Liked", "👍"],
    ["Reacted 👍 to", "sent"],
  ])("a '%s' tapback on the reply that came with one draft is a reaction; a following %s approves the draft", async (tap, word) => {
    const { leo, line, model, deps } = await setup((p) => [draft(p.leo, "email", LEO_BODY), say(LEO_ASK)]);
    await text(deps, "Draft a note to Leo about Acme");
    expect(line.texts()).toEqual([LEO_ASK, LEO_BODY]);

    await text(deps, `${tap} “${LEO_ASK}”`);
    expect(line.sent).toHaveLength(2); // no reply to a reaction
    expect((await lastInbound()).kind).toBe("reaction");
    expect(await statuses()).toEqual({ [leo]: "pending" });

    await text(deps, word);
    expect(line.texts().at(-1)).toBe("Logged as sent to Leo Park.");
    expect(line.sent).toHaveLength(3);
    expect(model.requests).toHaveLength(2);
    expect(await statuses()).toEqual({ [leo]: "approved" });
    const logged = await getDb().select().from(interactions);
    expect(logged.map((i) => [i.personId, i.type, i.summary])).toEqual([[leo, "email", "Sent: Hey Leo, want to co-invest in Acme's seed?"]]);
    expect((await lastInbound()).kind).toBe("command");
    const [approved] = await getDb().select().from(agentActions).where(eq(agentActions.tool, "approve_draft"));
    expect(approved).toMatchObject({ ok: true, input: { draft_id: await draftId(leo) } });
  });
});

describe("a long draft sent as two bubbles", () => {
  const bubbles = splitMessage(LONG_BODY);
  const second = bubbles[1] ?? "";

  it("splits the way these tests assume", () => {
    expect(LONG_BODY.length).toBeGreaterThan(1400);
    expect(LONG_BODY.length).toBeLessThanOrEqual(2000);
    expect(bubbles).toHaveLength(2);
    // The second bubble opens mid-line, so only the bubble (not a line of the draft) can match its quote.
    expect(LONG_BODY.split("\n").some((l) => l.trim().startsWith(second.slice(0, 20)))).toBe(false);
  });

  it.each([
    ["a cut-off", () => `Liked “${second.slice(0, 48)}…”`],
    ["a whole", () => `Loved “${second}”`],
  ])("a tapback with %s quote of the second bubble approves the draft end to end", async (_label, tapback) => {
    const { priya, line, model, deps } = await setup((p) => [draft(p.priya, "email", LONG_BODY), say(PRIYA_ASK)]);
    await text(deps, "Draft Priya a note on where the Fund I close stands");
    expect(line.texts()).toEqual([PRIYA_ASK, ...bubbles]);
    const id = await draftId(priya);
    expect((await outbound()).map((o) => [o.body, o.kind, o.refId, o.error])).toEqual([
      [PRIYA_ASK, "chat", null, null],
      [bubbles[0], "draft", id, null],
      [bubbles[1], "draft", id, null],
    ]);

    await text(deps, tapback());
    expect(line.texts().at(-1)).toBe("Logged as sent to Priya Patel.");
    expect(model.requests).toHaveLength(2);
    expect(await statuses()).toEqual({ [priya]: "approved" });
    const [logged] = await getDb().select().from(interactions);
    expect(logged).toMatchObject({ personId: priya, type: "email", summary: "Sent: Hi Priya,", notes: LONG_BODY });
    expect((await lastInbound()).kind).toBe("command");
    const [approved] = await getDb().select().from(agentActions).where(eq(agentActions.tool, "approve_draft"));
    expect(approved).toMatchObject({ ok: true, input: { draft_id: id }, undo: { kind: "unapprove_draft", id, interactionId: logged.id } });
  });
});

describe("drafts that open the same way", () => {
  const LEO_UPDATE = "Subject: Fund I update\nHey Leo, quick Fund I update before our call.";
  const PRIYA_UPDATE = "Subject: Fund I update\nHi Priya, quick Fund I update before your IC.";
  const ASK = "Which one was that about: the update to Leo or the one to Priya?";

  it.each(["Liked “Subject: Fund I update”", "Reacted 👍 to “Subject: Fund I upd…”", "Disliked “Subject: Fund I update”"])(
    "%s (only the shared subject) goes to the model; a quote of one body line then resolves that draft",
    async (tapback) => {
      const { leo, priya, line, model, deps } = await setup((p) => [
        calls(draft(p.leo, "email", LEO_UPDATE), draft(p.priya, "email", PRIYA_UPDATE)),
        say("Drafted the update for Leo and Priya."),
        say(ASK),
      ]);
      await text(deps, "Draft the Fund I update for Leo and Priya");
      expect(line.texts()).toEqual(["Drafted the update for Leo and Priya.", LEO_UPDATE, PRIYA_UPDATE]);

      await text(deps, tapback);
      expect(model.requests).toHaveLength(3);
      expect(ownerTextSeen(model, 2)).toBe(tapback);
      expect(line.texts().at(-1)).toBe(ASK);
      expect(await statuses()).toEqual({ [leo]: "pending", [priya]: "pending" });
      expect(await interactionCount()).toBe(0);
      expect((await lastInbound()).kind).toBe("chat");

      await text(deps, "Loved “Hey Leo, quick Fund I update…”");
      expect(line.texts().at(-1)).toBe("Logged as sent to Leo Park.");
      expect(model.requests).toHaveLength(3);
      expect(await statuses()).toEqual({ [leo]: "approved", [priya]: "pending" });
    },
  );
});

describe("an interrupted run whose 👍 has since become a reaction", () => {
  /** An inbound row as a webhook would have left it `minutes` ago, ready and unprocessed. */
  async function backdated(body: string, minutes: number): Promise<string> {
    const at = minutesAgo(minutes);
    const [r] = await getDb()
      .insert(channelMessages)
      .values({ userId: OWNER, provider: "test", providerMessageId: `old-${minutes}`, direction: "in", kind: "chat", bodyEnc: encrypt(body), media: [], readyAt: at, createdAt: at })
      .returning({ id: channelMessages.id });
    return r.id;
  }

  async function row(id: string) {
    const [r] = await getDb().select().from(channelMessages).where(eq(channelMessages.id, id));
    return { kind: r.kind, processed: r.processedAt !== null, error: r.error };
  }

  /**
   * A draft to Leo was waiting (not just shown), so the owner's 👍 went to the model
   * together with the text before it: one turn for [A, B], recorded against B. That
   * run logged the coffee and was killed. Then the draft was resolved elsewhere, so
   * 👍 on its own would now be a mere reaction and A would look like a lone chat run.
   */
  async function interruptedBatch(steps: Step[]) {
    const s = await setup(() => steps);
    const [d] = await getDb()
      .insert(pendingActions)
      .values({ userId: OWNER, personId: s.leo, channel: "email", bodyEnc: encrypt(LEO_BODY), createdAt: minutesAgo(30) })
      .returning({ id: pendingActions.id });
    const a = await backdated("Had coffee with Priya at Blue Bottle", 5);
    const b = await backdated("👍", 4);
    const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER, inboundMessageId: b, contextTokens: 1200 }).returning({ id: agentTurns.id });
    const ctx = { userId: OWNER, turnId: turn.id, sourceMessageId: b, now: s.deps.now(), tz: NY };
    const logCoffee = toolCall("log_interaction", { person_id: shortId(s.priya), type: "meeting", summary: "Coffee at Blue Bottle" }).tool_calls![0];
    await runAsOwner(OWNER, "channel", () => executeToolCall(logCoffee, ctx));
    expect(await interactionCount()).toBe(1);

    const waiting = { id: d.id, body: LEO_BODY };
    expect(parseCommand("👍", { drafts: [waiting], shownDraft: null, lastOutboundAsked: false, recentOutbound: [] })).toBeNull();
    await getDb().update(pendingActions).set({ status: "approved", resolvedAt: new Date() }).where(eq(pendingActions.id, d.id));
    expect(parseCommand("👍", { drafts: [], shownDraft: null, lastOutboundAsked: false, recentOutbound: [] })).toEqual({ kind: "reaction" });
    return { ...s, a, b };
  }

  it("the tick reports the cut-off covering both messages, with no model call and nothing redone", async () => {
    const { a, b, line, model, deps } = await interruptedBatch([]);

    expect(await runBriefTick(deps)).toEqual([{ ...TICK, recovered: 2 }]);
    expect(model.requests).toHaveLength(0);
    expect(line.texts()).toEqual([SAVED_COFFEE]);
    expect((await outbound()).map((o) => [o.kind, o.error])).toEqual([["system", null]]);
    expect(await row(a)).toEqual({ kind: "chat", processed: true, error: "interrupted" });
    expect(await row(b)).toEqual({ kind: "chat", processed: true, error: "interrupted" });
    expect(await getDb().select().from(agentTurns)).toHaveLength(1);
    expect(await interactionCount()).toBe(1);

    // Already reported: the next tick leaves it alone.
    expect(await runBriefTick(deps)).toEqual([TICK]);
    expect(line.sent).toHaveLength(1);
  });

  it("a new text drains the queue: the cut-off covers A and B, then only the new text gets a turn", async () => {
    const { a, b, line, model, deps } = await interruptedBatch([say("Nobody is going cold this week.")]);
    await text(deps, "who's going cold?");

    expect(line.texts()).toEqual([SAVED_COFFEE, "Nobody is going cold this week."]);
    expect(model.requests).toHaveLength(1);
    expect(ownerTextSeen(model, 0)).toBe("who's going cold?");
    expect(await row(a)).toEqual({ kind: "chat", processed: true, error: "interrupted" });
    expect(await row(b)).toEqual({ kind: "chat", processed: true, error: "interrupted" });
    const turns = await getDb().select().from(agentTurns);
    expect(turns).toHaveLength(2);
    expect(await interactionCount()).toBe(1);
  });
});

describe("a reply that failed to send along with its draft", () => {
  it("records both undelivered, the tick re-sends them in order as new rows, then a bare 👍 approves the draft", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const line = new CountingLine();
    const { priya, model, deps } = await setup((p) => [draft(p.priya, "email", DECK_BODY), say(PRIYA_ASK)], line);
    line.fail = true;
    const r = await text(deps, "Draft Priya a note with the deck");
    if (r.status !== "accepted") throw new Error(`expected accepted, got ${r.status}`);
    const id = await draftId(priya);

    expect(line.sent).toEqual([]);
    // Only the reply was tried; once it failed, the draft was recorded without a try.
    expect(line.tried.length).toBeGreaterThan(0);
    expect(new Set(line.tried)).toEqual(new Set([PRIYA_ASK]));
    expect((await outbound()).map((o) => [o.body, o.kind, o.error, o.refId])).toEqual([
      [PRIYA_ASK, "chat", NOT_DELIVERED, null],
      [DECK_BODY, "draft", NOT_DELIVERED, id],
    ]);
    const [turn] = await getDb().select().from(agentTurns).where(eq(agentTurns.inboundMessageId, r.messageId));
    expect(turn.error).toBe("reply not delivered");
    expect(await statuses()).toEqual({ [priya]: "pending" });

    line.fail = false;
    line.tried = [];
    expect(await runBriefTick(deps)).toEqual([{ ...TICK, redelivered: 2 }]);
    expect(line.tried).toEqual([PRIYA_ASK, DECK_BODY]);
    expect(line.texts()).toEqual([PRIYA_ASK, DECK_BODY]);
    const after = await outbound();
    expect(after.map((o) => [o.body, o.kind, o.error, o.refId])).toEqual([
      [PRIYA_ASK, "chat", RESENT, null],
      [DECK_BODY, "draft", RESENT, id],
      [PRIYA_ASK, "chat", null, null],
      [DECK_BODY, "draft", null, id],
    ]);
    expect(after.slice(0, 2).map((o) => o.providerMessageId)).toEqual([null, null]);
    expect(after.slice(2).map((o) => o.providerMessageId)).toEqual([expect.stringMatching(/^out-\d+$/), expect.stringMatching(/^out-\d+$/)]);
    expect(after[3].createdAt.getTime()).toBeGreaterThanOrEqual(after[2].createdAt.getTime());

    await text(deps, "👍");
    expect(line.texts().at(-1)).toBe("Logged as sent to Priya Patel.");
    expect(model.requests).toHaveLength(2);
    expect(await statuses()).toEqual({ [priya]: "approved" });
    const [logged] = await getDb().select().from(interactions);
    expect(logged).toMatchObject({ personId: priya, type: "email", summary: "Sent: Hi Priya, here's the Fund I deck." });
    expect((await lastInbound()).kind).toBe("command");
  });
});
