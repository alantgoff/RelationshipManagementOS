import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { estimateTokens, messageTokens, TOOL_SCHEMA_TOKENS } from "@/agent/context";
import type { ChatMessage, ChatRequest } from "@/agent/llm";
import { maybeUpdateThreadSummary, receiveInbound, type ReceiveResult } from "@/agent/runtime";
import { createBindingCode, insertOutbound, NOT_DELIVERED, RESENT } from "@/agent/store";
import { shortId } from "@/agent/tools";
import { LOOP_TOKEN_LIMIT, MAX_TURN_INPUT_CHARS } from "@/agent/turn";
import { getDb } from "@/db/client";
import { agentActions, agentTurns, channelMessages, interactions, threadSummaries } from "@/db/schema";
import { encrypt, decrypt } from "@/lib/crypto";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { actAs, resetDb, teardownDb } from "./helpers";
import { FakeLine, inbound, makeDeps, say, scriptedModel, text, toolCall, toolResults } from "./agent-harness";

/**
 * Turn recovery after the second review pass: a failed model call is retried
 * once as a final answer, a tool round too large for the budget is not run,
 * one turn reads at most MAX_TURN_INPUT_CHARS of owner text, the rolling
 * summary never folds past a queued message and labels undelivered agent
 * messages, and `why` doesn't blame a brief for a turn's reply.
 */

const OWNER = "owner-recovery";
const NY = "America/New_York";
const COULD_NOT_REACH = "I couldn't reach my model just now, so nothing was saved. Text me again in a minute.";
const BRIEF_WHY =
  "My last message was your brief: it comes straight from your records (follow-ups and reminders due, and who's going cold) and didn't change anything.";

type Steps = Parameters<typeof scriptedModel>[0];

/** The prompt a request sends, in the loop's own estimate: messages plus the tool schemas. */
const promptTokens = (req: ChatRequest) => req.messages.reduce((n, m) => n + messageTokens(m), 0) + (req.tools?.length ? TOOL_SCHEMA_TOKENS : 0);
const isFinalNote = (m: ChatMessage | undefined) => m?.role === "user" && /^\(Tools are off for the rest of this turn/.test(String(m.content));
const lastText = (req: ChatRequest) => String(req.messages.at(-1)?.content);
const filler = (chars: number) => "Long note about the fund, the LPs and who owes whom a reply. ".repeat(Math.ceil(chars / 60)).slice(0, chars);

/** Seed Priya, bind the owner's phone, and script the model (steps may use Priya's id). */
async function setup(steps: Steps | ((priya: string) => Steps)) {
  actAs(OWNER);
  await updateSettings({ timezone: NY, defaultCadences: {} });
  const priya = await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], company: "Halcyon" });
  const line = new FakeLine();
  const model = scriptedModel(typeof steps === "function" ? steps(priya.id) : steps);
  const deps = makeDeps(line, model.llm);
  const { code } = await createBindingCode(OWNER, "test", deps.now());
  expect((await text(deps, code)).status).toBe("bound");
  line.sent = [];
  return { line, model, deps };
}

const accepted = (r: ReceiveResult) => {
  if (r.status !== "accepted") throw new Error(`expected accepted, got ${r.status}`);
  return r;
};

const turns = () => getDb().select().from(agentTurns).orderBy(asc(agentTurns.createdAt));

async function row(id: string) {
  const [r] = await getDb().select().from(channelMessages).where(eq(channelMessages.id, id));
  return { processed: r.processedAt !== null, error: r.error };
}

let seq = 0;
/** A message row as an earlier run left it; inbound rows count as answered unless `processed: false`. */
async function seed(at: Date, body: string, opts: { direction: "in" | "out"; kind?: string; error?: string | null; processed?: boolean }) {
  const [r] = await getDb()
    .insert(channelMessages)
    .values({
      userId: OWNER,
      provider: "test",
      providerMessageId: `recovery-${++seq}`,
      direction: opts.direction,
      kind: opts.kind ?? "chat",
      bodyEnc: encrypt(body),
      createdAt: at,
      readyAt: at,
      processedAt: opts.processed === false ? null : at,
      error: opts.error ?? null,
    })
    .returning({ id: channelMessages.id });
  return r.id;
}

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

describe("a failed model call is retried once as the final answer", () => {
  it("answers from a final retry after the first call throws, and keeps the error on the turn", async () => {
    const { line, model, deps } = await setup([new Error("model overloaded (529)"), say("Priya is an LP prospect at Halcyon.")]);
    const r = accepted(await text(deps, "what do I know about Priya?"));

    expect(model.requests).toHaveLength(2);
    const [first, retry] = model.requests;
    expect(first.toolChoice).toBe("auto");
    expect(first.messages.some(isFinalNote)).toBe(false);
    // The retry has tools off and ends with the note; nothing else was added to the prompt.
    expect(retry.toolChoice).toBe("none");
    expect(isFinalNote(retry.messages.at(-1))).toBe(true);
    expect(retry.messages.filter(isFinalNote)).toHaveLength(1);
    expect(retry.messages.slice(0, -1)).toEqual(first.messages);

    expect(line.texts()).toEqual(["Priya is an LP prospect at Halcyon."]);
    const [turn] = await turns();
    expect(turn).toMatchObject({ inboundMessageId: r.messageId, steps: 1, model: "scripted", error: "model overloaded (529)" });
    expect(await row(r.messageId)).toEqual({ processed: true, error: null });
  });

  it("falls back to 'couldn't reach my model' when the retry throws too, recording both errors", async () => {
    const { line, model, deps } = await setup([new Error("503 from primary"), new Error("fallback timed out")]);
    const r = accepted(await text(deps, "who's going cold?"));

    expect(model.requests.map((q) => q.toolChoice)).toEqual(["auto", "none"]);
    expect(isFinalNote(model.requests[1].messages.at(-1))).toBe(true);
    expect(line.texts()).toEqual([COULD_NOT_REACH]);
    const [turn] = await turns();
    expect(turn.error).toContain("503 from primary");
    expect(turn.error).toContain("fallback timed out");
    expect(turn.error).toBe("503 from primary; then fallback timed out");
    expect(turn).toMatchObject({ steps: 0, model: null });
    expect(await getDb().select().from(agentActions)).toHaveLength(0);
    expect(await row(r.messageId)).toEqual({ processed: true, error: null });
  });

  it("after a tool round, retries once as final from the saved result, then reports what was saved", async () => {
    const { line, model, deps } = await setup((priya) => [
      toolCall("log_interaction", { person_id: shortId(priya), type: "meeting", summary: "Coffee at Blue Bottle" }),
      new Error("upstream reset"),
      new Error("upstream reset again"),
    ]);
    await text(deps, "Had coffee with Priya");

    expect(model.requests.map((q) => q.toolChoice)).toEqual(["auto", "auto", "none"]);
    const retry = model.requests[2];
    expect(toolResults(retry)).toHaveLength(1);
    expect(isFinalNote(retry.messages.at(-1))).toBe(true);
    expect(retry.messages.slice(0, -1)).toEqual(model.requests[1].messages);
    expect(line.texts()).toEqual([
      "Done: Logged meeting with Priya Patel: Coffee at Blue Bottle. I got cut off before finishing, so tell me if anything's missing.",
    ]);
    expect((await turns())[0].error).toBe("upstream reset; then upstream reset again");
    expect(await getDb().select().from(interactions)).toHaveLength(1);
  });
});

describe("a tool round too large for the turn's budget", () => {
  it("is not run when its call can't fit beside an already sizeable context; the next call is final", async () => {
    const notes = filler(23_000);
    let big: ChatMessage | undefined;
    const { line, model, deps } = await setup((priya) => {
      // The model echoes the owner's long notes (twice) into one tool call: ~46k characters of arguments.
      big = toolCall("log_interaction", { person_id: shortId(priya), type: "meeting", summary: `${notes}\n${notes}` });
      return [big, say("Those notes are too long to log in one go. Could you send me the short version?")];
    });
    const r = accepted(await text(deps, `Log my notes from coffee with Priya:\n${notes}`));

    expect(model.requests).toHaveLength(2);
    const [first, last] = model.requests;
    expect(first.toolChoice).toBe("auto");
    // The round wouldn't fit beside this context, though it would have beside a small one.
    expect(promptTokens(first) + messageTokens(big!)).toBeGreaterThan(LOOP_TOKEN_LIMIT);
    expect(promptTokens(first) - estimateTokens(notes) + messageTokens(big!)).toBeLessThan(LOOP_TOKEN_LIMIT - 1_000);

    // Not run: the call never entered the prompt, and no tool result or audit row exists.
    expect(last.toolChoice).toBe("none");
    expect(isFinalNote(last.messages.at(-1))).toBe(true);
    expect(last.messages.slice(0, -1)).toEqual(first.messages);
    expect(last.messages.some((m) => m.tool_calls?.length)).toBe(false);
    expect(toolResults(last)).toHaveLength(0);
    expect(await getDb().select().from(agentActions)).toHaveLength(0);
    expect(await getDb().select().from(interactions)).toHaveLength(0);

    for (const req of model.requests) expect(promptTokens(req)).toBeLessThanOrEqual(LOOP_TOKEN_LIMIT);
    const [turn] = await turns();
    expect(turn.contextTokens).toBeLessThanOrEqual(LOOP_TOKEN_LIMIT);
    expect(turn.error).toBeNull();
    expect(line.texts()).toEqual(["Those notes are too long to log in one go. Could you send me the short version?"]);
    expect(await row(r.messageId)).toEqual({ processed: true, error: null });
  });
});

describe("owner text per turn is capped at MAX_TURN_INPUT_CHARS", () => {
  it("answers two queued ~15k-character messages in two turns, one message each", async () => {
    const a = `First batch of LP notes. ${filler(15_000)}`;
    const b = `Second batch of LP notes. ${filler(15_000)}`;
    expect(a.length).toBeLessThanOrEqual(MAX_TURN_INPUT_CHARS);
    expect(a.length + b.length).toBeGreaterThan(MAX_TURN_INPUT_CHARS);
    // A third step in case the thread summary folds once the queue is empty.
    const { line, model, deps } = await setup([say("Read the first batch."), say("Read the second batch."), say("Owner sent two batches of LP notes.")]);
    const ra = accepted(await receiveInbound(deps, inbound(a)));
    const rb = accepted(await receiveInbound(deps, inbound(b)));
    await ra.work();
    await rb.work();

    const turnRequests = model.requests.filter((q) => q.tools?.length);
    expect(turnRequests).toHaveLength(2);
    expect(lastText(turnRequests[0]).endsWith(`\n\n${a}`)).toBe(true);
    expect(lastText(turnRequests[0])).not.toContain("Second batch");
    expect(lastText(turnRequests[1]).endsWith(`\n\n${b}`)).toBe(true);
    expect(lastText(turnRequests[1])).not.toContain("First batch");
    for (const req of turnRequests) expect(lastText(req)).not.toContain("The rest of this message was cut");

    expect(line.texts()).toEqual(["Read the first batch.", "Read the second batch."]);
    expect((await turns()).map((t) => t.inboundMessageId)).toEqual([ra.messageId, rb.messageId]);
    expect(await row(ra.messageId)).toEqual({ processed: true, error: null });
    expect(await row(rb.messageId)).toEqual({ processed: true, error: null });
  });

  it("counts the newline that joins queued messages, so a run exactly at the cap is split, not cut", async () => {
    const a = `First batch. ${filler(12_000 - 13)}`;
    const b = `Second batch. ${filler(12_000 - 14 - 5)} TAIL`;
    expect(a.length + b.length).toBe(MAX_TURN_INPUT_CHARS);
    const { line, model, deps } = await setup([say("Read the first batch."), say("Read the second batch."), say("Owner sent two batches of notes.")]);
    const ra = accepted(await receiveInbound(deps, inbound(a)));
    const rb = accepted(await receiveInbound(deps, inbound(b)));
    await ra.work();
    await rb.work();

    const turnRequests = model.requests.filter((q) => q.tools?.length);
    for (const req of turnRequests) expect(lastText(req)).not.toContain("The rest of this message was cut");
    expect(turnRequests).toHaveLength(2);
    expect(lastText(turnRequests[0]).endsWith(`\n\n${a}`)).toBe(true);
    expect(lastText(turnRequests[1]).endsWith(`\n\n${b}`)).toBe(true);
    expect(line.texts()).toEqual(["Read the first batch.", "Read the second batch."]);
  });

  it("never cuts a long message through an emoji (half a surrogate pair)", async () => {
    const body = `${"x".repeat(MAX_TURN_INPUT_CHARS - 1)}😀 and more after the cut`;
    expect(body.charCodeAt(MAX_TURN_INPUT_CHARS - 1)).toBeGreaterThanOrEqual(0xd800); // the cut lands mid-emoji
    const { model, deps } = await setup([say("I read the first part.")]);
    await text(deps, body);
    const last = lastText(model.requests[0]);
    expect(last).toContain(`${"x".repeat(100)}\n…(The rest of this message was cut`);
    expect(last).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it("cuts one 60k-character message with a note, keeping the prompt under the limit", async () => {
    const head = "Notes from the LP offsite. ";
    const body = `${head}${filler(60_000 - head.length - 12)} TAIL-MARKER`;
    expect(body.length).toBe(60_000);
    const { line, model, deps } = await setup([say("I read the first part. Could you send the rest in pieces?")]);
    const r = accepted(await text(deps, body));

    expect(model.requests).toHaveLength(1);
    const [req] = model.requests;
    const last = lastText(req);
    expect(last).toContain(`\n\n${body.slice(0, MAX_TURN_INPUT_CHARS)}\n…(The rest of this message was cut`);
    expect(last).toMatch(/ask the owner to send the rest in parts\.\)$/);
    expect(last).not.toContain("TAIL-MARKER");
    expect(last).not.toContain(body.slice(0, MAX_TURN_INPUT_CHARS + 1));
    expect(promptTokens(req)).toBeLessThan(LOOP_TOKEN_LIMIT);
    const [turn] = await turns();
    expect(turn.contextTokens).toBeLessThan(LOOP_TOKEN_LIMIT);
    expect(line.texts()).toEqual(["I read the first part. Could you send the rest in pieces?"]);
    expect(await row(r.messageId)).toEqual({ processed: true, error: null });
  });
});

/* ───────────── Rolling thread summary ───────────── */

const at = (k: number) => new Date(Date.UTC(2026, 8, 1, 12, k));
const summaryRow = async () => (await getDb().select().from(threadSummaries).where(eq(threadSummaries.userId, OWNER)))[0];

async function foldDeps(steps: Steps) {
  actAs(OWNER);
  await updateSettings({ timezone: NY, defaultCadences: {} });
  const model = scriptedModel(steps);
  return { model, deps: makeDeps(new FakeLine(), model.llm) };
}

describe("thread summary fold and the queue", () => {
  it("never folds a message at or after the oldest queued inbound, and folds past it once answered", async () => {
    const { model, deps } = await foldDeps([say("Summary of the first stretch."), say("Summary through the late LP notes.")]);
    // 40 answered messages of ~380 tokens each, a minute apart.
    for (let k = 0; k < 40; k++) await seed(at(k), `msg-${k} ${filler(1_500)}`, { direction: k % 2 ? "out" : "in" });
    // An owner message still waiting for its turn, between msg-19 and msg-20, and a brief sent that same instant.
    const queuedAt = new Date(at(19).getTime() + 30_000);
    const queued = await seed(queuedAt, "queued: Priya wants the deck Friday", { direction: "in", processed: false });
    await seed(queuedAt, "twin: Morning brief: Priya is due a check-in", { direction: "out", kind: "brief" });

    expect(await maybeUpdateThreadSummary(deps, OWNER, deps.now())).toBe(true);
    const s = await summaryRow();
    expect(s.coversThrough.getTime()).toBeLessThan(queuedAt.getTime());
    expect(s.coversThrough.toISOString()).toBe(at(19).toISOString());
    const transcript = String(model.requests[0].messages[1].content);
    for (const k of [0, 10, 19]) expect(transcript).toContain(`msg-${k} `);
    for (const k of [20, 25, 30]) expect(transcript).not.toContain(`msg-${k} `);
    expect(transcript).not.toContain("twin:");
    expect(transcript).not.toContain("queued:");

    // Still queued: plenty left to fold by size, but nothing before the queued message.
    expect(await maybeUpdateThreadSummary(deps, OWNER, deps.now())).toBe(false);
    expect(model.requests).toHaveLength(1);
    expect((await summaryRow()).coversThrough.toISOString()).toBe(at(19).toISOString());

    // Once answered, a later fold may pass it.
    await getDb().update(channelMessages).set({ processedAt: at(41) }).where(eq(channelMessages.id, queued));
    expect(await maybeUpdateThreadSummary(deps, OWNER, deps.now())).toBe(true);
    expect(model.requests).toHaveLength(2);
    const later = String(model.requests[1].messages[1].content);
    expect(later).toContain("queued: Priya wants the deck Friday");
    expect(later).toContain("twin:");
    expect(later).toContain("msg-20 ");
    expect(later).not.toContain("msg-19 ");
    const after = await summaryRow();
    expect(after.coversThrough.getTime()).toBeGreaterThan(queuedAt.getTime());
    expect(decrypt(after.summaryEnc)).toBe("Summary through the late LP notes.");
  });

  it("labels undelivered agent messages [NOT delivered] and leaves re-sent originals out", async () => {
    const { model, deps } = await foldDeps([say("Owner asked for the deck; it was re-sent.")]);
    const special: Record<number, { body: string; error: string }> = {
      3: { body: "msg-3 Here's the Fund I deck link.", error: NOT_DELIVERED },
      5: { body: "msg-5 Original that was re-sent later.", error: RESENT },
      7: { body: "msg-7 Priya is due a check-in.", error: `${NOT_DELIVERED} (gave up)` },
    };
    for (let k = 0; k < 30; k++) {
      const s = special[k];
      await seed(at(k), s?.body ?? `msg-${k} short note`, { direction: k % 2 ? "out" : "in", error: s?.error ?? null });
    }

    expect(await maybeUpdateThreadSummary(deps, OWNER, deps.now())).toBe(true);
    const [system, user] = model.requests[0].messages;
    expect(String(system.content)).toMatch(/Agent messages marked \[NOT delivered\] never reached the owner/);
    expect(String(system.content)).toMatch(/don't record them as anything the owner was told/);

    const transcript = String(user.content);
    // 08:0k in New York is 12:0k UTC.
    expect(transcript).toContain("Agent [NOT delivered] (2026-09-01 08:03): msg-3 Here's the Fund I deck link.");
    expect(transcript).toContain("Agent [NOT delivered] (2026-09-01 08:07): msg-7 Priya is due a check-in.");
    expect(transcript).toContain("Agent (2026-09-01 08:01): msg-1 short note");
    expect(transcript).toContain("Owner (2026-09-01 08:00): msg-0 short note");
    expect(transcript.match(/\[NOT delivered\]/g)).toHaveLength(2);
    expect(transcript).not.toContain("msg-5");
  });
});

/* ───────────── why ───────────── */

describe("why after a brief that went out mid-turn", () => {
  it("describes the turn when its reply went out after the brief, and the brief only once it is the newest", async () => {
    const { line, deps } = await setup([]);
    const t0 = Date.now() - 5 * 60_000;
    const ask = await seed(new Date(t0), "called Priya", { direction: "in" });
    // The turn starts, the scheduled brief goes out while it works, then the turn's reply.
    const [turn] = await getDb()
      .insert(agentTurns)
      .values({ userId: OWNER, inboundMessageId: ask, steps: 2, createdAt: new Date(t0 + 1_000) })
      .returning({ id: agentTurns.id });
    await getDb()
      .insert(agentActions)
      .values({ userId: OWNER, turnId: turn.id, tool: "log_interaction", ok: true, summary: "Logged call with Priya Patel: Quick call", createdAt: new Date(t0 + 2_000) });
    await seed(new Date(t0 + 10_000), "Morning! Priya Patel is due a check-in.", { direction: "out", kind: "brief" });
    await seed(new Date(t0 + 20_000), "Logged your call with Priya.", { direction: "out", kind: "chat" });

    await text(deps, "why");
    expect(line.texts()).toEqual(["My last answer was based on:\n- Logged call with Priya Patel: Quick call"]);

    // A brief sent after the reply is the last message, so `why` explains the brief.
    await insertOutbound({ userId: OWNER, provider: "test", providerMessageId: "brief-later", body: "Afternoon check: nothing due.", kind: "brief" });
    line.sent = [];
    await text(deps, "why");
    expect(line.texts()).toEqual([BRIEF_WHY]);
  });
});
