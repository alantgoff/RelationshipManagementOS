import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerInApp, receiveInApp, settleInApp } from "@/agent/app";
import { ownerChat, savedConnection } from "@/agent/model";
import { createBindingCode, insertInbound, insertOutbound, NOT_DELIVERED, updateAgentPrefs } from "@/agent/store";
import { TICK_BUDGET_MS, tickOwner } from "@/agent/tick";
import { GET as tick } from "@/app/api/cron/tick/route";
import { appChannel } from "@/channels/app";
import { getDb } from "@/db/client";
import { channelMessages, interactions, modelSettings, pendingActions } from "@/db/schema";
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
    await insertInbound({ userId: OWNER, provider: "app", providerMessageId: "a1", body: "hello", createdAt: new Date(now.getTime() - 60_000) });
    expect(await getThread(now)).toMatchObject({ waiting: true, stalled: false });
    expect(await getThread(new Date(now.getTime() + 5 * 60_000))).toMatchObject({ waiting: true, stalled: true });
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
  /** A provider that passes the check: it calls the tool with the word it was given. */
  function provider(answer?: (body: { model: string; messages: { content: string }[]; tools?: unknown[] }) => Response) {
    const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/models")) return reply({ data: [{ id: "old", created: 1 }, { id: "text-embedding-x", created: 9 }, { id: "good-model", created: 5, name: "Good" }] });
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
    expect(await findModels(OK)).toEqual([{ id: "good-model", name: "Good" }, { id: "old" }]);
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

  it.each([
    ["a refused key", 401, "invalid key", /^models\.test refused that key\./],
    ["no credit", 429, "quota", /out of credit or over its limit/],
    ["an unknown model", 404, "The model does not exist", /has no model called good-model/],
    ["a model without tools", 400, "good-model does not support tools", /can't use tools, which the assistant needs/],
  ])("LA-3 says what is wrong in plain words and saves nothing: %s", async (_, status, message, words) => {
    provider(() => reply({ error: { message } }, status));
    await expect(connectModel(OK)).rejects.toThrow(words);
    expect(await getDb().select().from(modelSettings)).toHaveLength(0);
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
    vi.stubEnv("RMOS_ENCRYPTION_KEY", "");
    expect((await previewCapture("blah blah")).askAssistant).toBe(false);
  });
});
