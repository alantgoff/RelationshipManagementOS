import { afterAll, beforeEach, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, interactions, people, type NewCompany, type NewPerson } from "@/db/schema";
import { companiesTable, dealsTable, networkOf, peopleTable } from "@/components/intelligence-view";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { intelligenceData } from "@/server/queries/intelligence";
import { actAs, resetDb, teardownDb } from "./helpers";

/** Spec 0009, from the database to what the page is given (IN-1, IN-2, IN-6). */

const OWNER = "intelligence-user";
const OTHER = "someone-else";
const all = featuresAt(MAX_LEVEL);
const NOW = new Date("2026-12-22T15:00:00Z");
const TODAY = Date.parse("2026-12-22T00:00:00Z") / 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

async function company(name: string, fields: Partial<NewCompany> = {}) {
  return (await getDb().insert(companies).values({ userId: OWNER, name, kind: "startup", createdAt: ago(0), ...fields }).returning({ id: companies.id }))[0].id;
}
async function person(fullName: string, fields: Partial<NewPerson> = {}) {
  return (await getDb().insert(people).values({ userId: OWNER, fullName, createdAt: ago(0), ...fields }).returning({ id: people.id }))[0].id;
}

/** The network with names in place of ids. */
async function named() {
  const { network, today } = networkOf(await intelligenceData(all, NOW), NOW);
  const label = new Map(network.nodes.map((n) => [n.id, n.label]));
  return { today, nodes: network.nodes.map((n) => `${n.type} ${n.label} -${today - n.day}`).sort(), links: network.links.map((l) => `${label.get(l.from)} ${l.kind} ${label.get(l.to)} -${today - l.day}`).sort() };
}

it("draws the owner's live network, dated from the log, and nobody else's", async () => {
  const paul = await person("Paul", { createdAt: ago(90) });
  const salt = await company("Saltmarsh", { dealStage: "diligence", dealStageSince: ago(18), sourcePersonId: paul });
  const jules = await person("Jules", { companyId: salt, company: "Saltmarsh", createdAt: ago(50) });
  const dana = await person("Dana", { createdAt: ago(80) });
  const gone = await person("Gone", { archivedAt: ago(1), companyId: salt, company: "Saltmarsh" });
  await company("Old Co", { archivedAt: ago(1), dealStage: "passed" });
  await getDb().insert(interactions).values([
    { userId: OWNER, personId: paul, type: "intro", occurredAt: ago(55), summary: "intro", introducedPersonId: jules },
    { userId: OWNER, personId: jules, type: "call", occurredAt: ago(60), summary: "backdated call" },
    { userId: OWNER, personId: gone, type: "intro", occurredAt: ago(5), summary: "intro", introducedPersonId: dana },
  ]);
  const [ask] = await getDb().insert(asks).values({ userId: OWNER, companyId: salt, title: "VP Sales" }).returning({ id: asks.id });
  await getDb().insert(askCandidates).values([
    { userId: OWNER, askId: ask.id, personId: dana, state: "helped", introducedAt: ago(12), stateSince: ago(3) },
    { userId: OWNER, askId: ask.id, personId: paul, state: "asked", stateSince: ago(3) },
  ]);
  const theirs = await company("Their Co", { userId: OTHER, dealStage: "new" });
  await person("Stranger", { userId: OTHER, companyId: theirs });

  const net = await named();
  expect(net.today).toBe(TODAY);
  expect(net.nodes).toEqual(["company Saltmarsh -60", "deal Saltmarsh deal -60", "person Dana -80", "person Jules -60", "person Paul -90"]);
  expect(net.links).toEqual([
    "Dana you_introduced Saltmarsh -12",
    "Jules works_at Saltmarsh -60",
    "Paul introduced Jules -55",
    "Paul sent Saltmarsh deal -60",
    "Saltmarsh deal deal Saltmarsh -60",
  ]);

  actAs(OTHER);
  expect((await named()).nodes).toEqual(["company Their Co -0", "deal Their Co deal -0", "person Stranger -0"]);
});

it("fills the three tables, and keeps LP and deal-source columns for their level", async () => {
  const co = await company("Halcyon", { round: "seed", dealStage: "term_sheet", dealStageSince: ago(4), raisingUsd: 8_000_000 });
  await person("Priya", { companyId: co, company: "Halcyon", roles: ["founder"] });
  await person("Elena", { roles: ["prospective_lp"], lpStage: "soft_commit", dealSourceQuality: "high" });
  const data = await intelligenceData(all, NOW);

  const priya = peopleTable(data, all, NOW).rows.find((r) => r.cells.name.text === "Priya")!;
  expect(priya.cells).toMatchObject({ company: { text: "Halcyon", href: `/companies/${co}` }, health: { health: "no_cadence" }, roles: { values: ["Founder"] }, updated: { sort: expect.any(Number) } });
  expect(priya.cells.lastContact).toBeUndefined();
  expect(companiesTable(data, NOW).rows[0].cells).toMatchObject({ kind: { text: "Startup" }, stage: { text: "Term sheet" }, people: { text: "1" }, round: { text: "Seed" } });
  expect(dealsTable(data).rows[0].cells).toMatchObject({ name: { text: "Halcyon" }, clock: { text: "for 4 days" }, lead: { text: "Priya" }, raising: { text: "$8M" } });

  const early = peopleTable(data, featuresAt(3), NOW);
  expect(early.columns.map((c) => c.key)).not.toContain("lpStage");
  expect(early.rows.flatMap((r) => Object.keys(r.cells)).filter((k) => k === "lpStage" || k === "dealSource")).toEqual([]);
});
