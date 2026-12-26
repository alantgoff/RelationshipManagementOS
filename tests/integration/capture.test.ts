import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { agentActions, agentTurns, companies, followUps, interactions, memoryFacts, people, reminders } from "@/db/schema";
import { resolvePlan } from "@/domain/language/resolve";
import type { ConfirmedPlan, PlanChoices } from "@/domain/language/types";
import { addDays, localDate } from "@/lib/time";
import { commitCapture, previewCapture, undoCapture } from "@/server/actions/capture";
import { archiveCompany, createCompany, setDealSource, setDealStage } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson } from "@/server/actions/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/** The box's server side (spec 0006 sections 2, 3 and 6): preview, save, undo, and whose records they touch. */

const OWNER = "owner-capture";
const today = () => localDate(new Date(), "UTC");
const db = getDb;

async function plan(text: string, opts: { subjectId?: string; choices?: PlanChoices } = {}): Promise<ConfirmedPlan> {
  const preview = await previewCapture(text, opts.subjectId);
  if (preview.kind !== "plan") throw new Error("read as a question");
  const settled = resolvePlan(preview.plan, opts.choices);
  if ("missing" in settled) throw new Error(`waiting for ${settled.missing}`);
  return settled;
}
const save = async (text: string, opts?: Parameters<typeof plan>[1]) => commitCapture(await plan(text, opts));
const company = async (name: string) => (await db().select().from(companies).where(eq(companies.name, name)))[0];
const person = async (name: string) => (await db().select().from(people).where(eq(people.fullName, name)))[0];
const seed = (fullName: string, at?: string) => createPerson({ fullName, roles: [], ...(at ? { company: at } : {}) });
async function counts() {
  const n = async (t: typeof people | typeof companies | typeof interactions | typeof followUps | typeof reminders) => (await db().select().from(t)).length;
  return { people: await n(people), companies: await n(companies), interactions: await n(interactions), followUps: await n(followUps), reminders: await n(reminders) };
}

beforeEach(async () => {
  await resetDb();
  actAs(OWNER);
});
afterAll(teardownDb);

describe("conversations", () => {
  it("SS-1 saves the meeting with its promise, and Undo removes both", async () => {
    const dana = await seed("Dana Ruiz");
    const before = await counts();
    const saved = await save("Coffee with Dana yesterday, send her the memo by tomorrow");
    expect(saved).toMatchObject({ saved: 1, total: 1 });
    const [i] = await db().select().from(interactions);
    expect(i).toMatchObject({ personId: dana.id, type: "meeting", summary: "Coffee with Dana" });
    expect(localDate(i.occurredAt, "UTC")).toBe(addDays(today(), -1));
    const [f] = await db().select().from(followUps);
    expect(f.description).toBe("Send her the memo");
    expect(localDate(f.dueAt!, "UTC")).toBe(addDays(today(), 1));
    const [turn] = await db().select().from(agentTurns);
    expect(turn).toMatchObject({ id: saved.turnId, provider: "web", model: "capture" });

    await undoCapture(saved.turnId);
    expect(await counts()).toEqual(before);
  });

  it("SS-3 adds someone new, in touch every month, before the conversation with them", async () => {
    const saved = await save("Lunch with Maya Lind today");
    const maya = await person("Maya Lind");
    expect(maya.cadenceDays).toBe(30);
    expect((await db().select().from(interactions))[0].personId).toBe(maya.id);
    await undoCapture(saved.turnId);
    expect(await counts()).toEqual({ people: 0, companies: 0, interactions: 0, followUps: 0, reminders: 0 });
  });

  it("SS-4 links an intro to both people", async () => {
    const paul = await seed("Paul Osei");
    await save("Paul introduced me to Lena Fox at Benchmark");
    const lena = await person("Lena Fox");
    expect((await db().select().from(interactions))[0]).toMatchObject({ personId: paul.id, type: "intro", introducedPersonId: lena.id });
    expect(await company("Benchmark")).toMatchObject({ kind: "other", dealStage: null, id: lena.companyId });
  });

  it("SS-5 ticks off the promise it keeps, and Undo opens it again", async () => {
    const dana = await seed("Dana Ruiz");
    await logInteraction({ personId: dana.id, type: "meeting", summary: "Coffee", occurredAt: daysAgo(3), followUps: [{ description: "Send her the memo" }] });
    const saved = await save("Sent Dana the memo");
    expect((await db().select().from(followUps))[0].completedAt).not.toBeNull();
    await undoCapture(saved.turnId);
    expect((await db().select().from(followUps))[0].completedAt).toBeNull();
    expect(await db().select().from(interactions)).toHaveLength(1);
  });

  it("saves what is owed to the owner, and a fact, with where it came from", async () => {
    await seed("Dana Ruiz");
    await save("Dana said she'll send the link tomorrow");
    expect((await db().select().from(reminders))[0].reason).toBe("Waiting on Dana Ruiz: send the link");
    const p = await plan("Coffee with Dana today");
    await commitCapture({ ...p, items: [{ kind: "fact", who: p.people[0].key, fact: "likes hiking", span: { start: 0, end: 5 } }] });
    expect((await db().select().from(memoryFacts))[0]).toMatchObject({ sourceKind: "web", sourceId: null });
  });

  it("answers a question and saves nothing", async () => {
    await seed("Dana Ruiz");
    const answer = await previewCapture("what do I know about Dana?");
    expect(answer.kind === "answer" && answer.lines.join("\n")).toContain("Dana Ruiz");
    expect(answer.kind === "answer" && answer.lines.join("\n")).not.toMatch(/\[[0-9a-f]{8}\]/);
    expect(await db().select().from(agentTurns)).toHaveLength(0);
  });
});

describe("companies and deals", () => {
  it("SS-14 example 1: the founder, the company, who sent it, and the day to check back", async () => {
    const paul = await seed("Paul Osei");
    const before = await counts();
    const saved = await save("Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March");
    expect(saved.failed).toBeUndefined();
    const acme = await company("Acme");
    expect(acme).toMatchObject({ kind: "startup", round: "seed", sector: "fintech", dealStage: "tracking", sourcePersonId: paul.id });
    expect(acme.revisitOn).toMatch(/-03-01$/);
    const jane = await person("Jane Kim");
    expect(jane).toMatchObject({ title: "CEO", roles: ["founder"], companyId: acme.id });
    expect((await db().select().from(interactions)).map((i) => [i.type, i.personId]).sort()).toEqual([["intro", paul.id], ["meeting", jane.id]].sort());

    expect((await undoCapture(saved.turnId)).notes).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it("SS-14 example 2: a call that starts a deal", async () => {
    const saved = await save("Call with Ravi Menon, founder of Tidewell, raising $3M seed. Send him the memo Friday");
    expect(saved.failed).toBeUndefined();
    expect(await company("Tidewell")).toMatchObject({ kind: "startup", round: "seed", raisingUsd: 3_000_000, dealStage: "met", sourcePersonId: null });
    expect(await db().select().from(followUps)).toHaveLength(1);
    await undoCapture(saved.turnId);
    expect(await counts()).toEqual({ people: 0, companies: 0, interactions: 0, followUps: 0, reminders: 0 });
  });

  it.each([
    ["Passed on Halcyon because the market is too small", "met", { dealStage: "passed", passReason: "the market is too small" }],
    ["Moving Halcyon to diligence", "met", { dealStage: "diligence" }],
    ["Too early for Halcyon, check back in 3 months", "new", { dealStage: "tracking" }],
    ["We invested in Halcyon", "term_sheet", { dealStage: "won", kind: "portfolio" }],
    ["Halcyon is raising a $12M Series A", "met", { dealStage: "met", round: "series_a", raisingUsd: 12_000_000 }],
  ] as const)("SS-14 %s, and one Undo puts everything back, the clock included", async (text, stage, after) => {
    const { id } = await createCompany({ name: "Halcyon", kind: "startup", round: "seed", raisingUsd: 5_000_000 });
    await setDealStage(id, stage);
    await db().update(companies).set({ dealStageSince: daysAgo(12) }).where(eq(companies.id, id));
    const before = await company("Halcyon");
    const saved = await save(text);
    expect(await company("Halcyon")).toMatchObject(after);
    expect((await undoCapture(saved.turnId)).notes).toEqual([]);
    expect(await company("Halcyon")).toEqual({ ...before, updatedAt: expect.any(Date) });
  });

  it("records who sent a deal without moving it", async () => {
    const paul = await seed("Paul Osei");
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const saved = await save("Paul sent me Halcyon");
    expect(await company("Halcyon")).toMatchObject({ dealStage: "met", sourcePersonId: paul.id });
    await undoCapture(saved.turnId);
    expect(await company("Halcyon")).toMatchObject({ dealStage: "met", sourcePersonId: null });
  });

  it("SS-18 does not move a deal that moved since the preview, and says so", async () => {
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const read = await plan("Passed on Halcyon");
    await setDealStage(id, "diligence");
    const result = await commitCapture(read);
    expect(result).toMatchObject({ saved: 0, total: 1, failed: "Halcyon is at Diligence now: it changed since you read this, so it was left where it is." });
    expect((await company("Halcyon")).dealStage).toBe("diligence");
  });

  it("Undo keeps a company something has been added to, and a deal moved since", async () => {
    const first = await save("Lunch with Maya Lind from Benchmark");
    await seed("Tom Reed", "Benchmark");
    expect((await undoCapture(first.turnId)).notes.join()).toContain("kept Benchmark");
    expect(await company("Benchmark")).toBeDefined();

    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const second = await save("Moving Halcyon to diligence");
    await setDealStage(id, "term_sheet");
    expect((await undoCapture(second.turnId)).notes.join()).toContain("changed since");
    expect((await company("Halcyon")).dealStage).toBe("term_sheet");
  });

  it("SS-17 never replaces who sent it, even if they were recorded after the preview", async () => {
    const [paul, dana] = [await seed("Paul Osei"), await seed("Dana Ruiz")];
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    expect(paul.id).not.toBe(dana.id);
    const read = await plan("Paul sent me Halcyon");
    await setDealSource(id, dana.id);
    expect((await commitCapture(read)).failed).toContain("Someone else is on file");
    expect((await company("Halcyon")).sourcePersonId).toBe(dana.id);
  });

  it("does not write to an archived company", async () => {
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const read = await plan("Passed on Halcyon");
    await archiveCompany(id);
    expect((await commitCapture(read)).failed).toContain("Halcyon is archived");
  });
});

describe("SS-11 and SS-19 whose records", () => {
  it("never reads, writes or undoes another owner's", async () => {
    const dana = await seed("Dana Ruiz");
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealStage(id, "met");
    const theirs = await plan("Coffee with Dana today");
    const saved = await save("Passed on Halcyon");

    actAs("someone-else");
    const preview = await previewCapture("Coffee with Dana today");
    expect(JSON.stringify(preview)).not.toContain(dana.id);
    const move = await previewCapture("Passed on Halcyon");
    expect(JSON.stringify(move)).not.toContain(id);
    expect((await commitCapture(theirs)).saved).toBe(0);
    await expect(undoCapture(saved.turnId)).rejects.toThrow("There's nothing to undo.");
    // Their page's person is no subject here.
    expect(JSON.stringify(await previewCapture("Coffee today", dana.id))).not.toContain("Dana");

    actAs(OWNER);
    expect((await company("Halcyon")).dealStage).toBe("passed");
    expect(await db().select().from(interactions)).toHaveLength(0);
  });
});

describe("what a browser may send", () => {
  it("refuses sizes, dates and references that do not add up", async () => {
    await seed("Dana Ruiz");
    const good = await plan("Coffee with Dana today");
    const [item] = good.items;
    if (item.kind !== "interaction") throw new Error("expected a conversation");
    const refused = (p: unknown) => expect(commitCapture(p as ConfirmedPlan)).rejects.toThrow();
    await refused({ ...good, items: Array.from({ length: 21 }, () => item) });
    await refused({ ...good, items: [{ ...item, summary: "x".repeat(301) }] });
    await refused({ ...good, items: [{ ...item, occurredOn: "2026-02-31" }] });
    await refused({ ...good, items: [{ ...item, who: "p9" }] });
    await refused({ ...good, people: [{ ...good.people[0], personId: "not-an-id" }] });
    await refused({ ...good, items: [] });
    await expect(previewCapture("x".repeat(2001))).rejects.toThrow();
    expect(await db().select().from(agentActions)).toHaveLength(0);
  });
});
