import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createBindingCode } from "@/agent/store";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentTurns, askCandidates, asks, companies, people } from "@/db/schema";
import type { CandidateState, Role } from "@/domain/enums";
import { featuresAt } from "@/domain/progression";
import { addCandidate, closeAsk, createAsk, removeCandidate, reopenAsk, setCandidateState } from "@/server/actions/asks";
import { archiveCompany, createCompany, setDealStage } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { archivePerson, createPerson, updatePerson } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { companyAsks, helpGiven, helpingWith, openAskCounts, portfolioBoard } from "@/server/queries/asks";
import { dealsBoard, getCompany } from "@/server/queries/companies";
import { getDashboard } from "@/server/queries/dashboard";
import { nextStepsFor, thisWeek } from "@/server/queries/next-steps";
import { listPeople } from "@/server/queries/people";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";
import { FakeLine, makeDeps, say, scriptedModel, text, THURSDAY_11AM_NY } from "./agent-harness";

/**
 * Spec 0008 sections 4 and 6: what the Portfolio page, a company's asks, a
 * person's "Helping with", the Deals page and the assistant read. Asks are
 * written through the real actions and dated in the database, since the app
 * stamps every move with the present.
 */

const OWNER = "portfolio-user";
const OTHER = "portfolio-other";
const NY = "America/New_York";
/** Thursday 2026-09-24, 11:00 in New York: the third quarter. */
const NOW = THURSDAY_11AM_NY;
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: NY, defaultCadences: {} });
  await setShowAllFeatures(true);
});
afterAll(teardownDb);

async function person(fullName: string, company: string | null, roles: Role[], extra: Partial<Parameters<typeof createPerson>[0]> = {}): Promise<{ id: string; companyId: string }> {
  const { id } = await createPerson({ fullName, company, roles, ...extra });
  const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
  return { id, companyId: row.companyId ?? "" };
}
/** A portfolio company with its founder. */
async function backed(company: string, founder: string) {
  const { id, companyId } = await person(founder, company, ["founder"]);
  await setDealStage(companyId, "won");
  return { founderId: id, companyId };
}
async function ask(companyId: string, title: string, daysAgo = 0, kind: "hire" | "customer" | "investor" | "advice" | "other" = "hire"): Promise<string> {
  const { id } = await createAsk({ companyId, kind, title });
  await getDb().update(asks).set({ openedAt: ago(daysAgo) }).where(eq(asks.id, id));
  return id;
}
async function on(askId: string, personId: string, state: CandidateState, since: Date, introducedAt: Date | null = null): Promise<string> {
  const { id } = await addCandidate(askId, personId);
  await getDb().update(askCandidates).set({ state, stateSince: since, introducedAt }).where(eq(askCandidates.id, id));
  return id;
}
const talk = (personId: string, daysAgo: number, type: "call" | "note" = "call") => logInteraction({ personId, type, summary: "Caught up", occurredAt: ago(daysAgo) });

describe("PS-7: the Portfolio page", () => {
  it("lists each portfolio company by name with its founders and its open asks, and nothing else", async () => {
    const okapi = await backed("Okapi", "Raj Mehta");
    const larkspur = await backed("Larkspur", "Noor Rahman");
    const noor2 = await person("Ada Lin", "Larkspur", ["founder"]);
    await person("Omar Ops", "Larkspur", ["operator"]);
    await person("Lou Lane", "Loom Labs", ["founder"]);
    const gone = await backed("Driftwood", "Dana Dropped");
    await archiveCompany(gone.companyId);
    // On file as portfolio with nobody's role saying founder: whoever leads there stands in.
    const { id: tern } = await createCompany({ name: "Tern", kind: "portfolio" });
    const sam = await person("Sam Ortiz", "Tern", []);
    await createCompany({ name: "Quiet Co", kind: "portfolio" });

    await talk(okapi.founderId, 3);
    const vp = await ask(okapi.companyId, "VP Sales", 12);
    const cfo = await ask(okapi.companyId, "CFO", 20);
    const old = await ask(okapi.companyId, "A pilot", 60, "customer");
    await closeAsk(old, "done");
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const kay = await person("Kay Ito", "Fernway", ["operator"]);
    await on(vp, ines.id, "asked", ago(2));
    await on(vp, kay.id, "introduced", ago(1), ago(1));

    const { companies: rows } = await portfolioBoard(NOW);
    expect(rows.map((c) => c.name)).toEqual(["Larkspur", "Okapi", "Quiet Co", "Tern"]);
    expect(rows[0].contacts.map((p) => [p.id, p.founder])).toEqual([[noor2.id, true], [larkspur.founderId, true]]);
    expect(rows[1].contacts).toEqual([{ id: okapi.founderId, name: "Raj Mehta", founder: true, health: "fresh", daysQuiet: 3 }]);
    // The longest wait first; who is on it by how far the intro has come.
    expect(rows[1].asks.map((a) => [a.id, a.daysOpen])).toEqual([[cfo, 20], [vp, 12]]);
    expect(rows[1].asks[1].candidates.map((c) => [c.name, c.state, c.daysAtState])).toEqual([["Kay Ito", "introduced", 1], ["Ines Duarte", "asked", 2]]);
    expect(rows[2]).toMatchObject({ contacts: [], asks: [] });
    expect(rows[3]).toMatchObject({ id: tern, contacts: [{ id: sam.id, founder: false, daysQuiet: null }] });

    actAs(OTHER);
    expect(await portfolioBoard(NOW)).toMatchObject({ companies: [], quiet: [], help: { current: { intros: 0, answered: 0, helped: 0 } } });
  });

  it("names exactly the founders 45 days or more without a conversation, longest first", async () => {
    const a = await backed("Acorn", "Ada Lin");
    const b = await backed("Birch", "Ben Osei");
    const c = await backed("Cedar", "Cleo Marsh");
    const d = await backed("Dogwood", "Dev Rao");
    await talk(a.founderId, 44);
    await talk(b.founderId, 45);
    await talk(c.founderId, 80);
    // A note is not a conversation, and Dev has only ever had one.
    await talk(c.founderId, 2, "note");
    await talk(d.founderId, 1, "note");
    // Not a founder, not a portfolio company, or archived: not on this line.
    await person("Omar Ops", "Birch", ["operator"]);
    await person("Lou Lane", "Loom Labs", ["founder"]);
    const e = await backed("Elm", "Eve Stone");
    await archivePerson(e.founderId);

    const { quiet } = await portfolioBoard(NOW);
    expect(quiet.map((p) => [p.name, p.company, p.daysQuiet])).toEqual([["Dev Rao", "Dogwood", null], ["Cleo Marsh", "Cedar", 80], ["Ben Osei", "Birch", 45]]);
    // The company's page reads the same day.
    const cedar = (await getCompany(c.companyId, featuresAt(6), NOW))!;
    expect(cedar.people[0].lastSpokeAt).toEqual(ago(80));
  });
});

describe("PS-6: help given", () => {
  it("counts the intros made, the asks closed as done and the people who helped in each quarter, on the owner's calendar", async () => {
    const { companyId } = await backed("Okapi", "Raj Mehta");
    const [ines, kay, dana, leo] = [await person("Ines Duarte", null, ["operator"]), await person("Kay Ito", null, ["operator"]), await person("Dana Whit", null, ["operator"]), await person("Leo Park", null, ["co_investor"])];
    const a1 = await ask(companyId, "VP Sales", 100);
    const a2 = await ask(companyId, "CFO", 100);
    const a3 = await ask(companyId, "A pilot", 100, "customer");
    // Q3 began at midnight in New York, 04:00 UTC on July 1. An hour before is still Q2 for the owner, though July in UTC.
    const q2End = new Date("2026-07-01T03:00:00Z");
    const q3Start = new Date("2026-07-01T04:00:00Z");
    await on(a1, ines.id, "helped", ago(10), ago(30));
    await on(a2, ines.id, "helped", ago(5), ago(20));
    await on(a1, kay.id, "introduced", q3Start, q3Start);
    // Introduced, and it went nowhere: the intro was still made.
    await on(a2, dana.id, "no_fit", ago(3), q2End);
    // Asked, never introduced.
    await on(a3, leo.id, "asked", ago(3));
    await closeAsk(a1, "done");
    await closeAsk(a2, "done");
    await closeAsk(a3, "dropped");
    await getDb().update(asks).set({ closedAt: ago(4) }).where(eq(asks.id, a1));
    await getDb().update(asks).set({ closedAt: q2End }).where(eq(asks.id, a2));
    await getDb().update(asks).set({ closedAt: ago(2) }).where(eq(asks.id, a3));

    expect(await helpGiven(NOW)).toEqual({
      // Ines is on two of its asks and met them once.
      current: { quarter: "Q3 2026", intros: 2, answered: 1, helped: 1 },
      previous: { quarter: "Q2 2026", intros: 1, answered: 1, helped: 0 },
    });
    // In UTC the same hour belongs to the new quarter.
    await updateSettings({ timezone: "UTC", defaultCadences: {} });
    expect(await helpGiven(NOW)).toMatchObject({ current: { intros: 3, answered: 2 }, previous: { intros: 0, answered: 0 } });

    // The record outlives the company's place on the page; reopening an ask takes its answer back.
    await updateSettings({ timezone: NY, defaultCadences: {} });
    await archiveCompany(companyId);
    expect((await helpGiven(NOW)).current).toMatchObject({ intros: 2, answered: 1 });
    await reopenAsk(a1);
    expect((await helpGiven(NOW)).current).toMatchObject({ intros: 2, answered: 0 });
    actAs(OTHER);
    expect((await helpGiven(NOW)).current).toMatchObject({ intros: 0, answered: 0, helped: 0 });
  });

  it("counts one intro once when the person is on several asks at the company, by the day it was first made", async () => {
    const okapi = await backed("Okapi", "Raj Mehta");
    const lark = await backed("Larkspur", "Noor Rahman");
    const ines = await person("Ines Duarte", null, ["operator"]);
    await on(await ask(okapi.companyId, "VP Sales", 20), ines.id, "introduced", ago(10), ago(10));
    await on(await ask(okapi.companyId, "Sales advice", 20, "advice"), ines.id, "introduced", ago(9), ago(9));
    expect((await helpGiven(NOW)).current.intros).toBe(1);
    // Another company is another intro.
    await on(await ask(lark.companyId, "VP Sales", 20), ines.id, "introduced", ago(8), ago(8));
    expect((await helpGiven(NOW)).current.intros).toBe(2);
    // Put on a second ask this quarter, they still met last quarter.
    await getDb().update(askCandidates).set({ introducedAt: ago(100) }).where(eq(askCandidates.introducedAt, ago(10)));
    expect(await helpGiven(NOW)).toMatchObject({ current: { intros: 1 }, previous: { intros: 1 } });
  });

  it("reaches back a whole quarter from the last day of a long one", async () => {
    const { companyId } = await backed("Okapi", "Raj Mehta");
    const id = await ask(companyId, "VP Sales");
    await closeAsk(id, "done");
    await getDb().update(asks).set({ closedAt: new Date("2026-07-01T04:00:00Z") }).where(eq(asks.id, id));
    expect((await helpGiven(new Date("2027-01-01T04:59:00Z"))).previous).toEqual({ quarter: "Q3 2026", intros: 0, answered: 1, helped: 0 });
  });
});

describe("a company's asks and the people on them", () => {
  it("suggests from the owner's own network: never someone there, already on it, or archived", async () => {
    const { founderId, companyId } = await backed("Okapi", "Raj Mehta");
    const vp = await ask(companyId, "VP Sales", 3);
    const dana = await person("Dana Whit", null, ["operator"], { title: "Chief of staff", tags: ["sales"] });
    const ines = await person("Ines Duarte", "Northwind", ["operator"], { title: "VP Sales" });
    const kay = await person("Kay Ito", "Fernway", ["operator"], { title: "VP Sales" });
    await person("Omar Ops", "Okapi", ["operator"], { title: "VP Sales" });
    const old = await person("Old Hand", null, ["operator"], { title: "VP Sales" });
    await archivePerson(old.id);
    await person("Grace Okafor", "Okafor Endowment", ["prospective_lp"]);
    // Equal on fit: whoever was spoken to most recently leads.
    await talk(dana.id, 6);
    for (const p of [ines, kay]) await talk(p.id, 5);
    await on(vp, kay.id, "no_fit", ago(1));

    const { open, closed } = await companyAsks(companyId, NOW);
    expect(closed).toEqual([]);
    expect(open).toHaveLength(1);
    expect(open[0].helpers).toEqual([
      { personId: ines.id, name: "Ines Duarte", reason: "Operator · VP Sales at Northwind" },
      { personId: dana.id, name: "Dana Whit", reason: "Operator · Chief of staff · tagged sales" },
    ]);
    expect(open[0].candidates).toMatchObject([{ personId: kay.id, state: "no_fit", archived: false }]);

    await closeAsk(vp, "dropped");
    expect(await companyAsks(companyId, NOW)).toMatchObject({ open: [], closed: [{ id: vp, status: "dropped", candidates: [{ personId: kay.id }] }] });

    // Someone else's company, or no company at all, has nothing to read.
    actAs(OTHER);
    expect(await companyAsks(companyId, NOW)).toEqual({ open: [], closed: [] });
    expect(await helpingWith(kay.id, NOW)).toEqual([]);
    expect(await openAskCounts([companyId])).toEqual(new Map());
    actAs(OWNER);
    expect(await companyAsks("not-an-id", NOW)).toEqual({ open: [], closed: [] });
    expect(founderId).toBeTruthy();
  });

  it("a person's page lists what they are helping with: open asks first, then how the others ended", async () => {
    const okapi = await backed("Okapi", "Raj Mehta");
    const lark = await backed("Larkspur", "Noor Rahman");
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const cfo = await ask(okapi.companyId, "CFO", 40);
    await on(cfo, ines.id, "helped", ago(8), ago(20));
    await closeAsk(cfo, "done");
    const vp = await ask(lark.companyId, "VP Sales", 9);
    const candidate = await on(vp, ines.id, "asked", ago(9));
    expect(await helpingWith(ines.id, NOW)).toMatchObject([
      { title: "VP Sales", company: "Larkspur", status: "open", state: "asked", daysAtState: 9 },
      { title: "CFO", company: "Okapi", status: "done", state: "helped", daysAtState: 8 },
    ]);
    await setCandidateState(candidate, "asked", "idea");
    await removeCandidate(candidate);
    expect((await helpingWith(ines.id, NOW)).map((h) => h.title)).toEqual(["CFO"]);
  });

  it("the Deals page counts what each company is still waiting on", async () => {
    const okapi = await backed("Okapi", "Raj Mehta");
    const lou = await person("Lou Lane", "Loom Labs", ["founder"]);
    await setDealStage(lou.companyId, "met");
    await ask(okapi.companyId, "VP Sales");
    await ask(okapi.companyId, "CFO");
    await closeAsk(await ask(okapi.companyId, "A pilot"), "done");
    const rows = await dealsBoard(featuresAt(6), NOW);
    expect(rows.map((r) => [r.company, r.openAsks])).toEqual([["Loom Labs", 0], ["Okapi", 2]]);
  });
});

describe("PS-8: the web and the assistant say the same", () => {
  let n = 0;
  async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER }).returning({ id: agentTurns.id });
    const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: NOW, tz: NY };
    const out = await runAsOwner(OWNER, "eval", () => executeToolCall({ id: `ps${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx));
    expect(out.ok, out.text).toBe(true);
    return out.text;
  }
  /** Okapi needs a VP Sales, with Ines thought of; Larkspur needs a design partner, and nobody is found. */
  async function book() {
    const okapi = await backed("Okapi", "Raj Mehta");
    const lark = await backed("Larkspur", "Noor Rahman");
    for (const f of [okapi, lark]) await talk(f.founderId, 2);
    await getDb().update(companies).set({ dealStageSince: ago(200) }).where(eq(companies.userId, OWNER));
    const ines = await person("Ines Duarte", "Northwind", ["operator"], { title: "VP Sales" });
    const kenji = await person("Kenji Watanabe", "Hollin", ["corporate"], { title: "Head of Partnerships" });
    for (const p of [ines, kenji]) await talk(p.id, 4);
    await on(await ask(okapi.companyId, "VP Sales", 6), ines.id, "idea", ago(3));
    await ask(lark.companyId, "A design partner", 15, "customer");
    return { okapi, lark, ines, kenji };
  }

  it("the same people carry the same steps on This week, in whats_due and in the context", async () => {
    const { lark, ines, okapi } = await book();
    const week = await thisWeek(await getDashboard(undefined, NOW), await ownerFeatures(OWNER), NOW);
    const top = (id: string) => week.steps.get(id)?.[0];
    expect(top(lark.founderId)).toMatchObject({ kind: "ask", title: "Find someone for Larkspur: A design partner", urgency: "now", findSomeone: true });
    expect(top(ines.id)).toMatchObject({ kind: "ask", title: "Ask Ines if they're open to meeting Okapi", companyId: okapi.companyId });
    expect(week.rows.map((p) => p.id)).toEqual(expect.arrayContaining([lark.founderId, ines.id]));

    const due = await tool("whats_due");
    expect(due).toContain("next: Find someone for Larkspur: A design partner");
    expect(due).toContain("next: Ask Ines if they're open to meeting Okapi");

    const line = new FakeLine();
    const model = scriptedModel([say("Noted.")]);
    const deps = makeDeps(line, model.llm, NOW);
    const { code } = await createBindingCode(OWNER, "test", NOW);
    await text(deps, code);
    await text(deps, "morning");
    const context = String(model.requests[0].messages.at(-1)?.content);
    expect(context).toContain("next: Find someone for Larkspur: A design partner");
  });

  it("a dossier says what their company needs, who is on it or might help, and what they are helping with", async () => {
    const { okapi, lark, ines, kenji } = await book();
    const dossier = async (id: string) => (await tool("get_person", { person_id: shortId(id) })).split("\n");
    const raj = await dossier(okapi.founderId);
    expect(raj).toContain("What their company needs:");
    expect(raj).toContain("- VP Sales, taken on 6 days ago; on it: Ines Duarte (idea)");
    expect(await dossier(lark.founderId)).toContain("- A design partner, taken on 15 days ago; nobody on it yet; might help: Kenji Watanabe (Corporate · Head of Partnerships at Hollin)");
    expect(await dossier(ines.id)).toContain("Helping with: VP Sales for Okapi (idea)");
    expect((await dossier(kenji.id)).join("\n")).not.toMatch(/needs:|Helping with/);
  });

  it("PS-9: below the portfolio level no ask step appears, and what is on file still reads", async () => {
    const { okapi, ines } = await book();
    const steps = await nextStepsFor(await listPeople({}, NOW), featuresAt(4), NOW);
    expect([...steps.values()].flat().filter((s) => s.kind === "ask")).toEqual([]);
    expect((await companyAsks(okapi.companyId, NOW)).open).toHaveLength(1);
    expect(await helpingWith(ines.id, NOW)).toHaveLength(1);
    // The founder's role is what makes the reach-out about the company, once the tools are there.
    await updatePerson(ines.id, { fullName: "Ines Duarte", company: "Northwind", roles: ["operator"] });
    expect(await helpingWith(ines.id, NOW)).toHaveLength(1);
  });
});
