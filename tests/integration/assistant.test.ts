import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerInApp, receiveInApp, settleInApp } from "@/agent/app";
import { ownerChat, savedConnection } from "@/agent/model";
import type { ChatRequest } from "@/agent/llm";
import { splitMessage } from "@/agent/runtime";
import { createBindingCode, insertInbound, insertOutbound, NOT_DELIVERED, updateAgentPrefs, withOwnerLock } from "@/agent/store";
import { TICK_BUDGET_MS, tickOwner } from "@/agent/tick";
import { GET as askThread, POST as sayToThread } from "@/app/api/assistant/route";
import { GET as tick } from "@/app/api/cron/tick/route";
import { appChannel } from "@/channels/app";
import { getDb } from "@/db/client";
import { channelMessages, interactions, modelSettings, pendingActions, threadSummaries } from "@/db/schema";
import { encrypt } from "@/lib/crypto";
import { connectModel, disconnectModel, findModels, say as sayInApp, settleDraft } from "@/server/actions/assistant";
import { previewCapture } from "@/server/actions/capture";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { getModelStatus, getThread } from "@/server/queries/assistant";
import { getProgressFor } from "@/server/queries/progress";
import { FakeLine, makeDeps, say, scriptedModel, text, THURSDAY_11AM_NY, toolCall } from "./agent-harness";
import { actAs, resetDb, teardownDb } from "./helpers";

/** The assistant in the app (spec 0010 section 1). `after()` needs a live request, so its work is captured and run by hand. */
const afterTasks = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    afterTasks.push(task);
  },
}));

const OWNER = "owner-app";
const now = THURSDAY_11AM_NY;

type Steps = Parameters<typeof scriptedModel>[0];
function app(steps: Steps, at = now) {
  const model = scriptedModel(steps);
  return { model, deps: { ...makeDeps(new FakeLine(), model.llm, at), adapter: appChannel } };
}
const tell = async (deps: ReturnType<typeof app>["deps"], words: string) => (await receiveInApp(deps, OWNER, words)).answer();
const bodies = async () => (await getThread(now)).messages.map((m) => [m.from, m.body]);

beforeEach(async () => {
  actAs(OWNER);
  afterTasks.length = 0;
  await resetDb();
  await updateSettings({ timezone: "America/New_York", defaultCadences: {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(teardownDb);

describe("talking to it", () => {
  it("LA-1 does what a text would: saves with the same tools, answers in the thread, and undo reverses it", async () => {
    const { id } = await createPerson({ fullName: "Priya Patel", roles: ["founder"] });
    const { deps, model } = app([toolCall("log_interaction", { person_id: id, type: "meeting", summary: "Coffee" }), say("Logged coffee with Priya.")]);
    await tell(deps, "coffee with priya");
    expect(await getDb().select().from(interactions)).toHaveLength(1);
    expect(await bodies()).toEqual([["you", "coffee with priya"], ["assistant", "Logged coffee with Priya."]]);
    expect(model.requests[0].messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("coffee with priya") });
    await tell(deps, "undo");
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });

  it("takes a message in at once and answers after the response", async () => {
    vi.stubEnv("LLM_PRIMARY_BASE_URL", "");
    const first = await sayInApp("  help  ");
    expect(first).toMatchObject({ waiting: true, stalled: false, messages: [{ from: "you", body: "help", byPhone: false }] });
    await afterTasks[0]();
    expect(await getThread()).toMatchObject({ waiting: false, messages: [{ body: "help" }, { from: "assistant" }] });
    await expect(sayInApp("   ")).rejects.toThrow();
  });

  it("LA-2 says so when no model is connected, and still saves a clear sentence", async () => {
    vi.stubEnv("LLM_PRIMARY_BASE_URL", "");
    vi.stubEnv("LLM_PRIMARY_MODEL", "");
    await createPerson({ fullName: "Dana Ruiz", roles: [] });
    const deps = { ...app([]).deps, llm: ownerChat };
    await tell(deps, "what's the weather?");
    await tell(deps, "Coffee with Dana today");
    const said = (await bodies()).filter(([from]) => from === "assistant").map(([, body]) => body);
    expect(said[0]).toMatch(/^No model is connected yet, and that's not a question I can answer by rule\./);
    expect(said[1]).toMatch(/^Saved: Dana Ruiz: Coffee with Dana\./);
  });

  it("LA-5 answers each message where it was sent, in one conversation", async () => {
    const line = new FakeLine();
    const phone = makeDeps(line, scriptedModel([say("By text.")]).llm);
    const { code } = await createBindingCode(OWNER, "test", now);
    await text(phone, code);
    line.sent = [];
    // Said in the app while nothing was running there: the phone's run must not answer it by text.
    await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "in the app" });
    await text(phone, "by phone");
    expect(line.texts()).toEqual(["By text."]);
    const inApp = app([say("In the app.")]);
    await answerInApp(inApp.deps, OWNER);
    expect(line.texts()).toEqual(["By text."]);
    const thread = (await getThread(now)).messages.slice(-4);
    expect(thread.map((m) => [m.body, m.byPhone])).toEqual([["in the app", false], ["by phone", true], ["By text.", true], ["In the app.", false]]);
    expect(JSON.stringify(inApp.model.requests[0].messages)).toContain("By text.");
  });

  it("marks what is waiting, and what waited so long nothing can be answering it", async () => {
    const id = (await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "hello" }))!;
    expect(await getThread()).toMatchObject({ waiting: true, stalled: false });
    expect(await getThread(new Date(Date.now() + 5 * 60_000))).toMatchObject({ waiting: true, stalled: true });
    // On the owner's own computer, the app was closed since: nobody is working on it, however recent.
    await getDb().update(channelMessages).set({ createdAt: new Date(Date.now() - process.uptime() * 1000 - 1_000) }).where(eq(channelMessages.id, id));
    expect(await getThread(new Date(Date.now() - process.uptime() * 1000))).toMatchObject({ stalled: true });
  });

  it("the page's own question picks up what was left waiting, once however often it asks", async () => {
    vi.stubEnv("LLM_PRIMARY_BASE_URL", "");
    await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "help", createdAt: new Date(Date.now() - 10 * 60_000) });
    expect(await (await askThread()).json()).toMatchObject({ waiting: true, stalled: true });
    await askThread();
    await Promise.all(afterTasks.map((task) => task()));
    expect(await (await askThread()).json()).toMatchObject({ waiting: false, stalled: false, messages: [{ body: "help" }, { from: "assistant" }] });
  });

  it("takes what the page sends, in JSON only, and says why it refuses", async () => {
    const post = (body: string, type = "application/json") => sayToThread(new Request("http://localhost/api/assistant", { method: "POST", headers: { "content-type": type }, body }));
    expect((await post('{"text":"help"}', "text/plain")).status).toBe(415);
    expect((await post("nonsense")).status).toBe(400);
    expect(await (await post(JSON.stringify({ text: "x".repeat(20_001) }))).json()).toEqual({ ok: false, error: "That's too long to read in one go. Send it in parts." });
    expect(await getDb().$count(channelMessages)).toBe(0);
    expect(await (await post('{"text":"help"}')).json()).toMatchObject({ ok: true, value: { waiting: true, messages: [{ body: "help" }] } });
  });

  it("a brief it was asked for is still on its way while the model writes it", async () => {
    await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"] });
    let during: unknown;
    const { deps } = app([]);
    await tell({ ...deps, llm: async () => {
      during = (await getThread()).waiting;
      return { message: say("Morning! Priya is going cold."), finishReason: "stop", provider: "primary", model: "m", latencyMs: 1 };
    } }, "Brief");
    expect(during).toBe(true);
    expect(await getThread()).toMatchObject({ waiting: false, messages: [{ body: "Brief" }, { kind: "brief", body: "Morning! Priya is going cold." }] });
  });

  it("gives a slow model its time for each message and for the summary, which holds up nothing", async () => {
    for (let i = 0; i < 26; i++) await insertOutbound({ userId: OWNER, provider: "app", body: `line ${i}`, kind: "chat" });
    await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "how is Priya?", createdAt: new Date(Date.now() - 10 * 60_000) });
    const given: (number | undefined)[] = [];
    let free: boolean | null = null;
    const { deps } = app([]);
    const slow = { ...deps, turnMs: 300_000, callCapMs: 120_000, llm: async (req: ChatRequest) => {
      given.push(req.timeoutMs);
      if (!req.tools) free = await withOwnerLock(OWNER, 0, async () => true);
      return { message: say("Fine."), finishReason: "stop", provider: "primary" as const, model: "m", latencyMs: 1 };
    } };
    // Even from a tick with little time of its own left.
    await tickOwner(slow, OWNER, "", Date.now() + 30_000);
    expect(given.slice(0, 2)).toEqual([120_000, 120_000]);
    expect(free).toBe(true);
    expect((await getDb().select().from(threadSummaries))[0].coversThrough).toBeInstanceOf(Date);
  });

  /** A long conversation, and a model that answers at once but takes its time over the summary. */
  async function withSummaryDue() {
    for (let i = 0; i < 26; i++) await insertOutbound({ userId: OWNER, provider: "app", body: `line ${i}`, kind: "chat" });
    const calls: string[] = [];
    let begun = () => {};
    const summing = new Promise<void>((done) => (begun = done));
    const { deps } = app([]);
    const llm = async (req: ChatRequest) => {
      calls.push(req.tools ? "turn" : "summary");
      if (!req.tools) {
        begun();
        await new Promise((done, failed) => (setTimeout(done, 300), req.signal!.addEventListener("abort", () => (calls.push("called off"), failed(new Error("called off"))))));
      }
      return { message: say("Fine."), finishReason: "stop", provider: "primary" as const, model: "m", latencyMs: 1 };
    };
    return { deps: { ...deps, turnMs: 300_000, callCapMs: 120_000, llm }, calls, summing };
  }

  it("a summary being written makes way for what the owner says next", async () => {
    const { deps, calls, summing } = await withSummaryDue();
    const first = tell(deps, "how is Priya?");
    await summing;
    await tell(deps, "and Sam?");
    await first;
    expect(calls).toEqual(["turn", "summary", "called off", "turn", "summary"]);
    expect(await getDb().$count(threadSummaries)).toBe(1);
  });

  it("several messages at once ask for one summary", async () => {
    const { deps, calls } = await withSummaryDue();
    await Promise.all(["one", "two", "three", "four"].map((words) => tell(deps, words)));
    expect(calls.filter((c) => c === "summary")).toHaveLength(1);
  });

  it("a message sent again because its answer got lost is taken in once", async () => {
    const id = "0b0f8f0e-6d5c-4c38-9a53-0c9b6d1f7a11";
    const post = (body: object) => sayToThread(new Request("http://localhost/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    for (let i = 0; i < 2; i++) expect(await (await post({ text: "help", id })).json()).toMatchObject({ ok: true, value: { messages: [{ body: "help" }] } });
    expect(await getDb().$count(channelMessages)).toBe(1);
    expect(await (await post({ text: "help", id: "not one of ours" })).json()).toMatchObject({ ok: false });
  });

  it("sends a model its own reasoning back with the tools it called", async () => {
    const { deps, model } = app([{ ...toolCall("search_people", { query: "priya" }), reasoning_content: "Look Priya up." }, say("Nobody by that name.")]);
    await tell(deps, "who is priya?");
    expect(model.requests[1].messages.find((m) => m.tool_calls)).toMatchObject({ reasoning_content: "Look Priya up." });
  });

  it("only promises a brief where one can come", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await runAsOwner(OWNER, "channel", () => tell(app([]).deps, "start"));
    expect((await runAsOwner(OWNER, "channel", getThread)).messages.at(-1)?.body).toMatch(/connect your phone in Settings/);
    vi.stubEnv("NODE_ENV", "test");
    await tell(app([]).deps, "start");
    expect((await getThread()).messages.at(-1)?.body).toMatch(/^Back on\. Your brief comes weekdays at/);
  });

  it("shows a forwarded picture as a note, a text that never arrived as such, and only this owner's messages", async () => {
    await insertInbound({ userId: OWNER, provider: "test", providerMessageId: "p1", body: 'see this\n<attachment type="image">\nA card: &lt;Sam&gt; &amp; Co\n</attachment>', processed: true });
    await insertOutbound({ userId: OWNER, provider: "test", body: "Got it.", kind: "chat", error: NOT_DELIVERED });
    await insertOutbound({ userId: "someone-else", provider: "app", body: "Private", kind: "chat" });
    const { messages } = await getThread();
    expect(messages.map((m) => [m.body, m.undelivered, m.day])).toEqual([["see this\n[image] A card: <Sam> & Co", false, "Today"], ["Got it.", true, "Today"]]);
  });
});

describe("drafts", () => {
  async function drafted() {
    const { id } = await createPerson({ fullName: "Priya Patel", roles: ["founder"] });
    const { deps } = app([toolCall("draft_message", { person_id: id, channel: "email", intent: "Send the deck", body: "Hi Priya, the deck is attached." }), say("Here's a draft.")]);
    await tell(deps, "draft a note to priya with the deck");
    const [draft] = (await getThread(now)).messages.flatMap((m) => m.draft ?? []);
    return { deps, draft };
  }

  it("LA-6 'I sent it' logs the message, once, and undo takes it back", async () => {
    const { deps, draft } = await drafted();
    expect(draft).toMatchObject({ to: "Priya Patel", channel: "email", status: "pending" });
    const thread = await settleDraft(draft.id, "sent");
    expect(thread.messages.at(-1)?.body).toBe("Logged as sent to Priya Patel.");
    expect(thread.messages.find((m) => m.draft)?.draft?.status).toBe("approved");
    expect(await getDb().select().from(interactions)).toMatchObject([{ type: "email", notes: "Hi Priya, the deck is attached." }]);
    await settleDraft(draft.id, "sent");
    expect(await getDb().select().from(interactions)).toHaveLength(1);
    await tell(deps, "undo");
    expect(await getDb().select().from(interactions)).toHaveLength(0);
    expect((await getDb().select().from(pendingActions))[0].status).toBe("pending");
  });

  it("a long one sent by text in parts is one message here, whole", async () => {
    const { draft } = await drafted();
    const whole = `Hi Priya,\n\n${"The deck is attached. ".repeat(70)}\n\nCould we talk Friday?`;
    await getDb().update(pendingActions).set({ bodyEnc: encrypt(whole) });
    await getDb().delete(channelMessages);
    for (const part of splitMessage(whole)) await insertOutbound({ userId: OWNER, provider: "test", body: part, kind: "draft", refId: draft.id });
    expect((await getThread()).messages).toMatchObject([{ body: whole, byPhone: true, draft: { id: draft.id } }]);
  });

  it("'Skip' drops it and logs nothing; another owner's draft is out of reach", async () => {
    const { deps, draft } = await drafted();
    expect(await settleInApp(deps, "someone-else", draft.id, "approve")).toBe(true);
    expect((await getDb().select().from(pendingActions))[0].status).toBe("pending");
    await settleDraft(draft.id, "skip");
    expect((await getDb().select().from(pendingActions))[0].status).toBe("rejected");
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });
});

describe("the morning brief in the app", () => {
  /** Thursday in New York, at a local hour. */
  const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 8, 24, hour + 4, minute));
  const run = (deps: ReturnType<typeof app>["deps"]) => tickOwner(deps, OWNER, "", Date.now() + TICK_BUDGET_MS);

  it("LA-7 is written once, and any time before noon if the computer was asleep", async () => {
    await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"] });
    expect(await run(app([], at(6)).deps)).toMatchObject({ sent: false });
    const { deps } = app([say("Morning! Priya is going cold.")], at(11, 40));
    expect(await run(deps)).toEqual({ userId: OWNER, sent: true, text: "Morning! Priya is going cold." });
    expect(await run(deps)).toMatchObject({ sent: false, skipped: "already_sent" });
    expect((await getThread(at(11, 45))).messages).toMatchObject([{ kind: "brief", body: "Morning! Priya is going cold." }]);
  });

  it("LA-7 is read also from a model that answers in parts", async () => {
    await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"] });
    const { deps } = app([{ role: "assistant", content: [{ type: "thinking", thinking: "Hm." } as never, { type: "text", text: "Morning! Priya is going cold." }] }]);
    expect(await tickOwner(deps, OWNER, "", Date.now() + TICK_BUDGET_MS)).toMatchObject({ sent: true, text: "Morning! Priya is going cold." });
  });

  it("LA-7 comes on the next tick when the app was closed while it was being written", async () => {
    await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"] });
    void run({ ...app([], at(8)).deps, llm: () => new Promise(() => {}) });
    await vi.waitFor(async () => expect(await run(app([say("Morning! Priya is going cold.")], at(9)).deps)).toMatchObject({ sent: true }));
    expect((await getThread(at(9))).messages).toHaveLength(1);
  });

  it("LA-7 not after noon, nor when turned off", async () => {
    await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"] });
    expect(await run(app([], at(12, 5)).deps)).toMatchObject({ skipped: "window_passed" });
    await updateAgentPrefs(OWNER, { proactiveEnabled: false });
    expect(await run(app([], at(8)).deps)).toMatchObject({ skipped: "stopped" });
  });

  it("the tick covers the owner of this computer with no phone line at all, and a hosted copy without one has nothing to do", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.stubEnv("SENDBLUE_API_KEY_ID", "");
    const ask = () => tick(new Request("http://127.0.0.1/api/cron/tick?dryRun=1", { headers: { authorization: "Bearer s3cret" } }));
    const res = await ask();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, dryRun: true, results: [{ userId: OWNER, sent: false }] });
    vi.stubEnv("NODE_ENV", "production");
    expect((await ask()).status).toBe(503);
  });

  it("picks up something said in the app that was never answered", async () => {
    await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "help", createdAt: new Date(Date.now() - 10 * 60_000) });
    expect(await run(app([], at(20)).deps)).toMatchObject({ recovered: 1 });
    expect((await getDb().select().from(channelMessages).where(eq(channelMessages.direction, "out")))[0].provider).toBe("app");
  });
});

describe("connecting a model", () => {
  const KEY = "sk-test-key-1234567890";
  const OK = { baseUrl: "https://models.test/v1", apiKey: KEY, model: "good-model" };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  /** A provider that passes the check: it calls the tool with the word it was given. Like Anthropic, it lists models only for a request that names its version. */
  function provider(answer?: (body: { model: string; messages: { content: string }[]; tools?: unknown[] }) => Response) {
    const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/models")) return !new Headers(init?.headers).get("anthropic-version") ? reply({ error: { message: "anthropic-version: header is required" } }, 400) : reply({ data: [{ id: "old", created: 1 }, { id: "text-embedding-x", created: 9 }, { id: "good-model", created: 5, name: "Good" }] });
      const body = JSON.parse(String(init?.body)) as Parameters<NonNullable<typeof answer>>[0];
      if (answer) return answer(body);
      const word = /The word is (\w+)/.exec(body.messages[0].content)?.[1];
      return reply({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "report_word", arguments: JSON.stringify({ word }) } }] }, finish_reason: "tool_calls" }] });
    });
    vi.stubGlobal("fetch", mock);
    return mock;
  }

  it("LA-4 checks it with a real call, keeps the key encrypted, never shows it, and uses only this model from then on", async () => {
    vi.stubEnv("LLM_PRIMARY_BASE_URL", "https://env.test/v1");
    vi.stubEnv("LLM_PRIMARY_MODEL", "env-model");
    const mock = provider();
    expect(await findModels(OK)).toEqual({ models: [{ id: "good-model", name: "Good" }, { id: "old" }] });
    expect((await getProgressFor(OWNER)).assistant).toBe(false);
    await connectModel({ ...OK, baseUrl: " models.test/v1/chat/completions/ " });
    const [row] = await getDb().select().from(modelSettings);
    expect(row).toMatchObject({ userId: OWNER, baseUrl: "https://models.test/v1", model: "good-model" });
    expect(row.apiKeyEnc).not.toContain(KEY);
    const status = await getModelStatus();
    expect(status.saved).toEqual({ baseUrl: "https://models.test/v1", model: "good-model", hasKey: true });
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect((await getProgressFor(OWNER)).assistant).toBe(true);

    mock.mockClear();
    await runAsOwner(OWNER, "channel", () => ownerChat({ messages: [{ role: "user", content: "The word is hi" }] }));
    expect(mock.mock.calls.map(([url]) => String(url))).toEqual(["https://models.test/v1/chat/completions"]);
    expect(new Headers(mock.mock.calls[0][1]?.headers).get("authorization")).toBe(`Bearer ${KEY}`);

    // The same address with the key left out keeps the key; another address never gets it.
    await connectModel({ ...OK, apiKey: "", model: "old" });
    expect((await savedConnection(OWNER))?.apiKey).toBe(KEY);
    mock.mockClear();
    await connectModel({ ...OK, apiKey: "", baseUrl: "https://elsewhere.test/v1" });
    expect(new Headers(mock.mock.calls[0][1]?.headers).get("authorization")).toBeNull();

    await disconnectModel();
    expect(await getDb().select().from(modelSettings)).toHaveLength(0);
  });

  it("asks a model on this computer one thing at a time, and starts each one's clock when its turn comes", async () => {
    provider();
    await connectModel({ ...OK, baseUrl: "http://localhost:11434/v1", apiKey: "" });
    let busy = 0;
    let most = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      most = Math.max(most, ++busy);
      await new Promise((done) => setTimeout(done, 120));
      busy--;
      init.signal!.throwIfAborted();
      return reply({ choices: [{ message: { role: "assistant", content: "hi" } }] });
    });
    const ask = () => runAsOwner(OWNER, "channel", () => ownerChat({ messages: [], timeoutMs: 200 }));
    expect((await Promise.all([ask(), ask(), ask()])).map((r) => r.message.content)).toEqual(["hi", "hi", "hi"]);
    expect(most).toBe(1);
  });

  it.each([
    ["a refused key", 401, "invalid key", /^models\.test refused that key\./],
    ["no credit", 429, "quota", /out of credit or over its limit/],
    ["an unknown model", 404, "The model does not exist", /has no model called good-model/],
    ["a model without tools", 400, "good-model does not support tools", /can't use tools, which the assistant needs/],
    ["a model without tools, as OpenRouter says it", 404, "No endpoints found that support tool use.", /can't use tools, which the assistant needs/],
    ["a refused key, as Google says it", 400, "API key not valid. Please pass a valid API key.", /refused that key/],
    ["a model for other work", 404, "This is not a chat model and thus not supported in the v1/chat/completions endpoint.", /isn't made for conversations/],
    ["too little context", 400, "The model is loaded with context length of only 4096 tokens. Try to load it with a larger context length.", /longer context \(32k or more\)/],
    ["a page that isn't a model", 200, "Unexpected endpoint", /Check the address: it usually ends in \/v1/],
    ["a redirect elsewhere", 307, "", /passes requests on to another address/],
    ["anything else, in its own words", 500, "Our \"cluster\" is down", /error \(500\)\. It says: Our "cluster" is down Try again/],
  ])("LA-3 says what is wrong in plain words and saves nothing: %s", async (_, status, message, words) => {
    provider(() => reply({ error: { message } }, status));
    await expect(connectModel(OK)).rejects.toThrow(words);
    expect(await getDb().select().from(modelSettings)).toHaveLength(0);
  });

  it("LA-3 refuses a model that uses the tool but can't go on from there", async () => {
    provider((body) => {
      if (body.messages.length > 3) return reply({ error: { message: "No such luck" } }, 400);
      const word = /The word is (\w+)/.exec(body.messages[0].content)?.[1];
      return reply({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "report_word", arguments: JSON.stringify({ word }) } }] } }] });
    });
    await expect(connectModel(OK)).rejects.toThrow(/It says: No such luck/);
    expect(await getDb().select().from(modelSettings)).toHaveLength(0);
  });

  it("lets a model's name be typed when the provider's list is no use, but not when the key is", async () => {
    const answers = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => reply(body, status)));
    answers(404, {});
    expect(await findModels(OK)).toEqual({ models: [], problem: "Nothing answers at that address on models.test. Check the address." });
    answers(200, { error: "Unexpected endpoint" });
    expect(await findModels(OK)).toMatchObject({ models: [], problem: expect.stringContaining("usually ends in /v1") });
    answers(200, [{ id: "bare-list" }]);
    expect(await findModels(OK)).toEqual({ models: [{ id: "bare-list" }] });
    answers(400, { error: { message: "API key not valid" } });
    await expect(findModels(OK)).rejects.toThrow(/refused that key/);
    answers(307, {});
    await expect(findModels(OK)).rejects.toThrow(/passes requests on/);
  });

  it("LA-3 refuses a model that ignores the tool, or on this computer one that drops the start of a long message", async () => {
    provider(() => reply({ choices: [{ message: { role: "assistant", content: "Sure!" }, finish_reason: "stop" }] }));
    await expect(connectModel(OK)).rejects.toThrow(/didn't use the tool/);
    provider(() => reply({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "report_word", arguments: '{"word":"line"}' } }] } }] }));
    await expect(connectModel({ ...OK, baseUrl: "http://localhost:11434/v1", apiKey: "" })).rejects.toThrow(/longer context/);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    await expect(connectModel({ ...OK, baseUrl: "localhost:11434/v1", apiKey: "" })).rejects.toThrow(/Nothing is answering at localhost:11434/);
  });

  it("takes only an address a key is safe with", async () => {
    const mock = provider();
    for (const baseUrl of ["", "http://models.test/v1", "ftp://models.test", "https://user:pw@models.test/v1", "https://models.test/v1?key=abc", "http://localhost.evil.test/v1"]) {
      await expect(connectModel({ ...OK, baseUrl }), baseUrl).rejects.toThrow();
    }
    for (const apiKey of ["sk-ant-…igAA", "sk ant", "sk-\u200bant"]) await expect(connectModel({ ...OK, apiKey }), apiKey).rejects.toThrow(/character that doesn't belong/);
    expect(mock).not.toHaveBeenCalled();
  });

  it("LA-8 a hosted copy refuses to be pointed at an address, and calls nothing", async () => {
    const mock = provider();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_DEV_AUTH", "");
    await expect(runAsOwner(OWNER, "channel", () => connectModel(OK))).rejects.toThrow(/server's settings/);
    await expect(runAsOwner(OWNER, "channel", () => findModels(OK))).rejects.toThrow(/server's settings/);
    expect(mock).not.toHaveBeenCalled();
    expect((await runAsOwner(OWNER, "channel", getModelStatus)).canConnect).toBe(false);
  });
});

describe("the 'What happened?' box", () => {
  it("offers the assistant for what it can't read, and only then", async () => {
    await createPerson({ fullName: "Dana Ruiz", roles: [] });
    expect(await previewCapture("who should I introduce to Acme?")).toMatchObject({ kind: "answer", askAssistant: true });
    expect(await previewCapture("blah blah")).toMatchObject({ kind: "plan", askAssistant: true });
    expect((await previewCapture("Coffee with Dana today")).askAssistant).toBeFalsy();
    expect((await previewCapture("who needs me?")).askAssistant).toBeFalsy();
    for (const unusable of ["", "a".repeat(64)]) {
      vi.stubEnv("RMOS_ENCRYPTION_KEY", unusable);
      expect((await previewCapture("blah blah")).askAssistant).toBe(false);
    }
  });
});
