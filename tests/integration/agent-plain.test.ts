import { desc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createBindingCode } from "@/agent/store";
import { getDb } from "@/db/client";
import { agentTurns, companies, followUps, interactions } from "@/db/schema";
import { resolvePlan } from "@/domain/language/resolve";
import { commitCapture, previewCapture, undoCapture } from "@/server/actions/capture";
import { createCompany, setDealStage } from "@/server/actions/companies";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { FakeLine, makeDeps, say, scriptedModel, text, toolCall } from "./agent-harness";
import { actAs, resetDb, teardownDb } from "./helpers";

/** The assistant when no model answers (spec 0006 section 4). It is Thursday, September 24, 2026. */

const OWNER = "owner-plain";
const down = () => [new Error("model down"), new Error("model down")];

async function connect(steps: Parameters<typeof scriptedModel>[0]) {
  const line = new FakeLine();
  const model = scriptedModel(steps);
  const deps = makeDeps(line, model.llm);
  const { code } = await createBindingCode(OWNER, "test", deps.now());
  await text(deps, code);
  const send = async (body: string) => {
    line.sent = [];
    await text(deps, body);
    return line.texts().join("\n");
  };
  return { send, model };
}
const stage = async () => (await getDb().select().from(companies))[0].dealStage;

beforeEach(async () => {
  await resetDb();
  actAs(OWNER);
  await updateSettings({ timezone: "America/New_York", defaultCadences: {} });
  await createPerson({ fullName: "Dana Ruiz", roles: [] });
});
afterAll(teardownDb);

describe("with no model", () => {
  it("SS-9 saves a clear sentence, says what and when, and undo reverses it", async () => {
    const { send } = await connect(down());
    expect(await send("Coffee with Dana yesterday, send her the memo by Friday")).toBe(
      "Saved: Dana Ruiz: Coffee with Dana. Meeting, Wed Sep 23 (you said 'yesterday'); You promised: Send her the memo, due Fri Sep 25. Say undo if I got it wrong.",
    );
    expect(await getDb().select().from(followUps)).toHaveLength(1);
    const [turn] = await getDb().select().from(agentTurns).orderBy(desc(agentTurns.createdAt));
    expect(turn).toMatchObject({ model: "rules", error: expect.stringContaining("model down") });
    expect(await send("undo")).toMatch(/^Undid: /);
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });

  it("SS-20 passes on a deal by text, and undo reverses it", async () => {
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const { send } = await connect(down());
    expect(await send("Passed on Halcyon because the market is too small")).toBe("Saved: Halcyon: Passed, was Met. Reason: the market is too small. Say undo if I got it wrong.");
    expect(await stage()).toBe("passed");
    await send("undo");
    expect(await stage()).toBe("met");
  });

  it("SS-2 names both people it could mean, and saves nothing", async () => {
    await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: [] });
    await createPerson({ fullName: "Priya Nair", roles: [] });
    const { send } = await connect(down());
    const reply = await send("Coffee with Priya today");
    expect(reply).toMatch(/^I know two people called Priya: /);
    expect(reply).toContain("Priya Shah (Halcyon)");
    expect(reply).toContain("Priya Nair");
    expect(reply).toMatch(/Say it again with the last name\. Nothing was saved\.$/);
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });

  it.each([
    ["hello", /^I can't reach my model right now, and I couldn't read that reliably by rule, so nothing was saved\./],
    ["what's the weather?", /^I can't reach my model right now, and that's not a question I can answer by rule\./],
    ["Coffee with Marcus today", /^I don't know who Marcus is\. Say it again with their full name\. Nothing was saved\./],
    ["Might pass on Halcyon", /nothing was saved/i],
  ])("%s", async (body, reply) => {
    const { send } = await connect(down());
    expect(await send(body)).toMatch(reply);
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });

  it("answers about a person from the records, without ids", async () => {
    const { send } = await connect(down());
    const reply = await send("what do I know about Dana?");
    expect(reply).toContain("Dana Ruiz");
    expect(reply).not.toMatch(/\[[0-9a-f]{8}\]/);
  });

  it("keeps the plain apology for a long message", async () => {
    const { send } = await connect(down());
    expect(await send(`Coffee with Dana today. ${"She talked about hiring. ".repeat(70)}`)).toMatch(/^I can't reach my model right now, so nothing was saved\./);
  });
});

describe("with a model", () => {
  it("SS-9 never reads by rule, even when the model has nothing to say", async () => {
    const { send } = await connect([say("Noted."), say(""), say("")]);
    expect(await send("Coffee with Dana today")).toBe("Noted.");
    expect(await send("Coffee with Dana today")).toMatch(/didn't manage to answer/);
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });

  it("can move a deal, and refuses one that has moved", async () => {
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const { send } = await connect([toolCall("set_deal_stage", { company: "halcyon", stage: "diligence" }), say("Moved."), toolCall("set_deal_stage", { company: "Halcyon", stage: "passed", from: "met" }), say("It moved.")]);
    await send("Halcyon is going into diligence");
    expect(await stage()).toBe("diligence");
    await send("pass on it");
    expect(await stage()).toBe("diligence");
  });
});

describe("SS-10 whose undo", () => {
  it("a texted undo never reverses the web's, and the web's reverses only its own", async () => {
    const { send } = await connect(down());
    await send("Call with Dana yesterday");
    const preview = await previewCapture("Coffee with Dana today");
    const plan = preview.kind === "plan" ? resolvePlan(preview.plan) : null;
    if (!plan || "missing" in plan) throw new Error("not read");
    const web = await commitCapture(plan);
    expect(await getDb().select().from(interactions)).toHaveLength(2);

    expect(await send("undo")).toContain("Undid");
    const left = await getDb().select().from(interactions);
    expect(left.map((i) => i.summary)).toEqual(["Coffee with Dana"]);
    expect(await send("undo")).toBe("There's nothing to undo.");
    const [texted] = await getDb().select().from(agentTurns).where(eq(agentTurns.model, "rules"));
    await expect(undoCapture(texted.id)).rejects.toThrow("There's nothing to undo.");
    await undoCapture(web.turnId);
    expect(await getDb().select().from(interactions)).toHaveLength(0);
  });
});
