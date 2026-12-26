import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, followUps, interactions, people, userSettings, type NewCompany, type NewPerson } from "@/db/schema";
import { OPEN_DEAL_STAGES, type InteractionType } from "@/domain/enums";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { dealFlowText, dealsBoard, getCompany, listCompanies, listCompaniesForPicker } from "@/server/queries/companies";
import { nextStepsFor } from "@/server/queries/next-steps";
import { listPeople } from "@/server/queries/people";
import { getPerson } from "@/server/queries/person";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0007 section 4, the reads behind the Deals, Company and Companies pages
 * (VC-6, VC-7, VC-8). Rows are written directly so the reads stand on their own,
 * and no deal step's wording is pinned: a step is compared with the one the
 * shared model gives the same person.
 */

const OWNER = "companies-user";
const OTHER = "someone-else";
const all = featuresAt(MAX_LEVEL);
/** A Tuesday; the Monday of its week is Dec 21. */
const NOW = new Date("2026-12-22T15:00:00Z");
const ago = (days: number, hour = 12) => new Date(Date.UTC(2026, 11, 22 - days, hour));

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

async function company(name: string, fields: Partial<NewCompany> = {}): Promise<string> {
  const [row] = await getDb().insert(companies).values({ userId: OWNER, name, kind: "startup", ...fields }).returning({ id: companies.id });
  return row.id;
}

async function person(fullName: string, fields: Partial<NewPerson> = {}): Promise<string> {
  const [row] = await getDb().insert(people).values({ userId: OWNER, fullName, ...fields }).returning({ id: people.id });
  return row.id;
}

async function talk(personId: string, type: InteractionType, at: Date, summary: string = type, userId = OWNER): Promise<string> {
  const [row] = await getDb().insert(interactions).values({ userId, personId, type, occurredAt: at, summary }).returning({ id: interactions.id });
  return row.id;
}

/** An open promise to `personId`, due `dueAt`. */
async function promise(personId: string, description: string, dueAt: Date): Promise<void> {
  const interactionId = await talk(personId, "call", ago(15));
  await getDb().insert(followUps).values({ userId: OWNER, interactionId, description, dueAt });
}

async function setTimeZone(timezone: string): Promise<void> {
  await getDb().insert(userSettings).values({ userId: OWNER, timezone }).onConflictDoUpdate({ target: userSettings.userId, set: { timezone } });
}

/** The lines under a section of the Monday notes ("New", "Moved", "Waiting on me"), without their dashes. */
function section(text: string, title: string): string[] {
  const block = text.split("\n\n").find((b) => new RegExp(`^${title} \\(\\d+\\)\n`).test(b));
  if (!block) return [];
  const [header, ...lines] = block.split("\n");
  expect(header).toBe(`${title} (${lines.length})`);
  return lines.map((l) => l.replace(/^- /, ""));
}

/** A pipeline with something at every stage, and everything that must stay off it. */
async function pipeline() {
  const paul = await person("Paul Chen", { roles: ["deal_source"] });
  const acme = await company("Acme Robotics", { dealStage: "new", dealStageSince: ago(2), round: "seed", sector: "Robotics", sourcePersonId: paul, raisingUsd: 4_000_000 });
  await company("Loom Labs", { dealStage: "new", dealStageSince: ago(7), round: "series_a" });
  await company("Old News", { dealStage: "new", dealStageSince: ago(8) });
  await company("Zephyr", { dealStage: "met", dealStageSince: ago(30) });
  await company("Aster", { dealStage: "met", dealStageSince: ago(10) });
  await company("Nimbus", { dealStage: "met" });
  const tidepool = await company("Tidepool Energy", { dealStage: "diligence", dealStageSince: ago(3), sector: "Energy" });
  const halcyon = await company("Halcyon", { dealStage: "partner_meeting", dealStageSince: ago(20) });
  await company("Summit", { kind: "portfolio", dealStage: "won", dealStageSince: ago(1) });
  const dropped = await company("Dropped", { dealStage: "passed", dealStageSince: ago(12), passReason: "Too early for us" });
  await company("Gone Co", { dealStage: "lost", dealStageSince: ago(60) });
  await company("Quill", { dealStage: "tracking", dealStageSince: ago(40), revisitOn: "2027-03-01" });
  await company("Pine", { dealStage: "tracking", dealStageSince: ago(5), revisitOn: "2027-01-15" });
  // Never on the board: archived, no deal, or someone else's.
  await company("Shelved Inc", { dealStage: "diligence", dealStageSince: ago(1), archivedAt: ago(0) });
  await company("Beacon Capital", { kind: "investor" });
  await getDb().insert(companies).values({ userId: OTHER, name: "Their Deal", kind: "startup", dealStage: "new", dealStageSince: ago(1) });

  const priya = await person("Priya Shah", { roles: ["founder"], cadenceDays: 45, companyId: acme, createdAt: ago(30) });
  await person("Omar Ops", { roles: ["operator"], companyId: acme, createdAt: ago(40) });
  const tara = await person("Tara Tide", { roles: ["founder"], cadenceDays: 45, companyId: tidepool });
  await talk(tara, "meeting", ago(4));
  // An overdue promise leads whatever else is going on (spec 0004), so these two leads have a step that is due now.
  const hana = await person("Hana Halcyon", { roles: ["founder"], cadenceDays: 45, companyId: halcyon });
  await promise(hana, "send the memo", ago(2));
  const dana = await person("Dana Dropped", { roles: ["founder"], cadenceDays: 45, companyId: dropped });
  await promise(dana, "share the pass note", ago(1));
  return { paul, acme, priya, tara, hana, dana, halcyon, tidepool };
}

describe("dealsBoard (VC-6)", () => {
  it("lists every deal that is not archived, in stage order: longest at a stage first, Tracking by the day to check back", async () => {
    await pipeline();
    const rows = await dealsBoard(all, NOW);
    expect(rows.map((r) => [r.stage, r.company])).toEqual([
      ["new", "Old News"],
      ["new", "Loom Labs"],
      ["new", "Acme Robotics"],
      ["met", "Zephyr"],
      ["met", "Aster"],
      ["met", "Nimbus"],
      ["diligence", "Tidepool Energy"],
      ["partner_meeting", "Halcyon"],
      ["won", "Summit"],
      ["passed", "Dropped"],
      ["lost", "Gone Co"],
      ["tracking", "Pine"],
      ["tracking", "Quill"],
    ]);
  });

  it("carries the deal's facts, who sent it, the lead contact and the days at stage", async () => {
    const { paul, acme, priya } = await pipeline();
    const rows = await dealsBoard(all, NOW);
    const row = (name: string) => rows.find((r) => r.company === name)!;
    expect(row("Acme Robotics")).toMatchObject({
      companyId: acme,
      kind: "startup",
      round: "seed",
      sector: "Robotics",
      stage: "new",
      stageSince: ago(2),
      daysAtStage: 2,
      revisitOn: null,
      raisingUsd: 4_000_000,
      passReason: null,
      source: { id: paul, name: "Paul Chen" },
      // The founder leads, though a colleague was added first.
      lead: { id: priya, name: "Priya Shah" },
    });
    expect(row("Dropped")).toMatchObject({ stage: "passed", passReason: "Too early for us", daysAtStage: 12, source: null });
    expect(row("Pine")).toMatchObject({ revisitOn: "2027-01-15", daysAtStage: 5 });
    expect(row("Summit")).toMatchObject({ kind: "portfolio", stage: "won", daysAtStage: 1 });
    // A clock that was never started is unknown, not zero.
    expect(row("Nimbus")).toMatchObject({ stageSince: null, daysAtStage: null });
  });

  it("gives each deal its lead contact's next step from the shared model, and none when nobody is attached", async () => {
    await pipeline();
    const rows = await dealsBoard(all, NOW);
    const shared = await nextStepsFor(await listPeople({ sort: "name" }, NOW), all, NOW);
    const led = rows.filter((r) => r.lead);
    expect(led.map((r) => r.company).sort()).toEqual(["Acme Robotics", "Dropped", "Halcyon", "Tidepool Energy"]);
    for (const r of led) {
      expect(r.step).not.toBeNull();
      expect(r.step).toEqual(shared.get(r.lead!.id)![0]);
    }
    for (const r of rows.filter((x) => !x.lead)) expect(r.step).toBeNull();
    expect(rows.find((r) => r.company === "Halcyon")?.step).toMatchObject({ kind: "keep_promise", title: "Send the memo", urgency: "now" });
  });

  it("counts days at stage as calendar days in the owner's timezone", async () => {
    // 6pm on Dec 14 in Los Angeles is already Dec 15 in UTC; now is 1am on Dec 22 in Los Angeles.
    await company("Edge Case", { dealStage: "new", dealStageSince: new Date("2026-12-15T02:00:00Z") });
    const now = new Date("2026-12-22T09:00:00Z");
    expect((await dealsBoard(all, now))[0].daysAtStage).toBe(7);
    expect(section(await dealFlowText(all, now), "New")).toEqual(["Edge Case"]);
    await setTimeZone("America/Los_Angeles");
    expect((await dealsBoard(all, now))[0].daysAtStage).toBe(8);
    expect(await dealFlowText(all, now)).toBe("Nothing new in deal flow this week.");
  });
});

describe("dealFlowText (VC-6)", () => {
  it("names exactly the companies added and moved in the last seven days", async () => {
    await pipeline();
    const text = await dealFlowText(all, NOW);
    expect(text.split("\n\n")[0]).toBe("Deal flow, week of Dec 21");
    // Seven days ago counts, eight does not; an archived company and another owner's are never named.
    expect(section(text, "New")).toEqual(["Loom Labs · Series A", "Acme Robotics · Seed · Robotics, from Paul Chen"]);
    expect(section(text, "Moved")).toEqual(["Tidepool Energy → Diligence", "Summit → Invested", "Pine → Tracking"]);
    for (const absent of ["Old News", "Shelved Inc", "Their Deal", "Beacon Capital", "Gone Co", "Quill"]) expect(text).not.toContain(absent);
  });

  it("lists what is waiting on the owner: deals still open or being tracked whose step is due now", async () => {
    await pipeline();
    const [text, rows] = await Promise.all([dealFlowText(all, NOW), dealsBoard(all, NOW)]);
    const waiting = section(text, "Waiting on me");
    expect(waiting).toContain("Halcyon: Send the memo");
    // The same rows the Deals page shows decide it, in the same order.
    const stillLive = [...OPEN_DEAL_STAGES, "tracking"];
    expect(waiting).toEqual(rows.filter((r) => r.step?.urgency === "now" && stillLive.includes(r.stage)).map((r) => (r.step!.title.includes(r.company) ? r.step!.title : `${r.company}: ${r.step!.title}`)));
    // A deal already passed on is not waiting, however urgent its founder's step.
    expect(rows.find((r) => r.company === "Dropped")?.step?.urgency).toBe("now");
    expect(waiting.some((l) => l.startsWith("Dropped:"))).toBe(false);
  });

  it("says so when there is nothing to report", async () => {
    await company("Gone Co", { dealStage: "lost", dealStageSince: ago(60) });
    await company("Beacon Capital", { kind: "investor" });
    expect(await dealFlowText(all, NOW)).toBe("Nothing new in deal flow this week.");
  });
});

describe("getCompany (VC-7)", () => {
  it("shows one timeline across everyone there, newest first, with the people and who sent the deal", async () => {
    const paul = await person("Paul Chen", { roles: ["deal_source"] });
    const acme = await company("Acme Robotics", { dealStage: "diligence", dealStageSince: ago(9), round: "seed", domain: "acme.io", sourcePersonId: paul });
    const other = await company("Loom Labs");
    const priya = await person("Priya Shah", { roles: ["founder"], title: "CEO", cadenceDays: 30, companyId: acme, createdAt: ago(50) });
    const omar = await person("Omar Ops", { roles: ["operator"], title: "COO", cadenceDays: 30, companyId: acme, createdAt: ago(60) });
    const gail = await person("Gail Gone", { roles: ["founder"], companyId: acme, createdAt: ago(90), archivedAt: ago(5) });
    const zoe = await person("Zoe New", { roles: [], companyId: acme, createdAt: ago(1) });
    const lou = await person("Lou Loom", { roles: ["founder"], companyId: other });

    await talk(gail, "meeting", ago(40), "First pitch");
    await talk(priya, "call", ago(20), "Caught up on the round");
    await talk(omar, "email", ago(6), "Sent the data room");
    await talk(zoe, "note", ago(4), "Joined from a competitor");
    await talk(priya, "meeting", ago(3), "Customer references");
    await talk(lou, "meeting", ago(1), "Not Acme");
    await talk(paul, "call", ago(2), "Paul on what he is seeing");

    const detail = (await getCompany(acme, all, NOW))!;
    expect(detail.company).toMatchObject({ id: acme, name: "Acme Robotics", kind: "startup", round: "seed", domain: "acme.io", dealStage: "diligence" });
    expect(detail.timeline.map((t) => [t.personName, t.type, t.summary])).toEqual([
      ["Priya Shah", "meeting", "Customer references"],
      ["Zoe New", "note", "Joined from a competitor"],
      ["Omar Ops", "email", "Sent the data room"],
      ["Priya Shah", "call", "Caught up on the round"],
      ["Gail Gone", "meeting", "First pitch"],
    ]);
    expect(detail.timeline[0]).toMatchObject({ personId: priya, occurredAt: ago(3), notes: null });
    // People who are not archived come first, by name; the archived founder is still listed. When they last spoke is a conversation, never a note.
    expect(detail.people).toEqual([
      { id: omar, fullName: "Omar Ops", title: "COO", roles: ["operator"], health: "fresh", lastSpokeAt: ago(6), archivedAt: null },
      { id: priya, fullName: "Priya Shah", title: "CEO", roles: ["founder"], health: "fresh", lastSpokeAt: ago(3), archivedAt: null },
      { id: zoe, fullName: "Zoe New", title: null, roles: [], health: "no_cadence", lastSpokeAt: null, archivedAt: null },
      { id: gail, fullName: "Gail Gone", title: null, roles: ["founder"], health: "no_cadence", lastSpokeAt: ago(40), archivedAt: ago(5) },
    ]);
    expect(detail.source).toEqual({ id: paul, name: "Paul Chen" });
    expect(detail.lead).toEqual({ id: priya, name: "Priya Shah" });
    // The step is the one the lead contact's own page shows.
    const lead = (await listPeople({ sort: "name" }, NOW)).filter((p) => p.id === priya);
    expect(detail.step).toEqual((await nextStepsFor(lead, all, NOW)).get(priya)![0]);
  });

  it("returns a company with nobody attached, an archived one, and nothing for an id that is not one", async () => {
    const empty = await company("Empty Co", { dealStage: "new", dealStageSince: ago(1) });
    const shelved = await company("Shelved Inc", { archivedAt: ago(2) });
    expect(await getCompany(empty, all, NOW)).toMatchObject({ company: { id: empty }, source: null, lead: null, step: null, people: [], timeline: [] });
    expect((await getCompany(shelved, all, NOW))?.company.archivedAt).toEqual(ago(2));
    expect(await getCompany("00000000-0000-4000-8000-000000000000", all, NOW)).toBeNull();
    expect(await getCompany("new", all, NOW)).toBeNull();
  });
});

describe("listCompanies and the picker", () => {
  async function book() {
    const acme = await company("Acme Robotics", { sector: "Robotics", domain: "acme.io", round: "seed", dealStage: "met", dealStageSince: ago(3) });
    await company("aardvark labs", { kind: "other" });
    await company("Beacon Capital", { kind: "investor", domain: "beacon.vc" });
    await company("Yale Endowment", { kind: "lp", sector: "Endowment" });
    await company("100% Solar", { sector: "Climate_tech" });
    await company("Zombie Inc", { kind: "other", archivedAt: ago(3) });
    await getDb().insert(companies).values({ userId: OTHER, name: "Acme Robotics Europe", kind: "startup", sector: "Robotics" });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme });
    const omar = await person("Omar Ops", { roles: ["operator"], companyId: acme });
    const gail = await person("Gail Gone", { roles: ["founder"], companyId: acme, archivedAt: ago(1) });
    await talk(priya, "meeting", ago(9));
    await talk(omar, "email", ago(6));
    await talk(gail, "call", ago(4));
    return { acme };
  }
  const names = async (filter?: Parameters<typeof listCompanies>[0]) => (await listCompanies(filter)).map((c) => c.name);

  it("lists the owner's companies by name, with how many people are there and the last conversation with any of them", async () => {
    const { acme } = await book();
    const rows = await listCompanies();
    expect(rows.map((c) => c.name)).toEqual(["100% Solar", "aardvark labs", "Acme Robotics", "Beacon Capital", "Yale Endowment"]);
    // Two people who are not archived; the latest conversation was with the one who is.
    expect(rows[2]).toEqual({ id: acme, name: "Acme Robotics", kind: "startup", round: "seed", sector: "Robotics", dealStage: "met", archivedAt: null, peopleCount: 2, lastContactAt: ago(4) });
    expect(rows[3]).toMatchObject({ kind: "investor", round: null, sector: null, dealStage: null, peopleCount: 0, lastContactAt: null });
  });

  it("filters by kind and searches name, sector and domain without case", async () => {
    await book();
    expect(await names({ kind: "startup" })).toEqual(["100% Solar", "Acme Robotics"]);
    expect(await names({ kind: "lp" })).toEqual(["Yale Endowment"]);
    expect(await names({ q: "ROBOT" })).toEqual(["Acme Robotics"]);
    expect(await names({ q: "  beacon.VC " })).toEqual(["Beacon Capital"]);
    expect(await names({ q: "endow" })).toEqual(["Yale Endowment"]);
    expect(await names({ q: "a", kind: "other" })).toEqual(["aardvark labs"]);
    // What the owner typed is matched as written, not as a pattern.
    expect(await names({ q: "%" })).toEqual(["100% Solar"]);
    expect(await names({ q: "_" })).toEqual(["100% Solar"]);
    expect(await names({ q: "nobody by that name" })).toEqual([]);
  });

  it("hides archived companies unless asked for them", async () => {
    await book();
    expect(await names()).not.toContain("Zombie Inc");
    const withArchived = await listCompanies({ archived: true });
    expect(withArchived.map((c) => c.name)).toEqual(["100% Solar", "aardvark labs", "Acme Robotics", "Beacon Capital", "Yale Endowment", "Zombie Inc"]);
    expect(withArchived[5].archivedAt).toEqual(ago(3));
    expect(await names({ q: "zombie" })).toEqual([]);
    expect(await names({ q: "zombie", archived: true })).toEqual(["Zombie Inc"]);
  });

  it("offers the picker every company that is not archived, by name, with its kind", async () => {
    const { acme } = await book();
    const picker = await listCompaniesForPicker();
    expect(picker.map((c) => [c.name, c.kind])).toEqual([
      ["100% Solar", "startup"],
      ["aardvark labs", "other"],
      ["Acme Robotics", "startup"],
      ["Beacon Capital", "investor"],
      ["Yale Endowment", "lp"],
    ]);
    expect(picker[2]).toEqual({ id: acme, name: "Acme Robotics", kind: "startup" });
  });
});

describe("a person's company (getPerson)", () => {
  it("names the company with its kind and deal stage; an archived company shows no deal", async () => {
    const acme = await company("Acme Robotics", { dealStage: "diligence", dealStageSince: ago(3) });
    const beacon = await company("Beacon Capital", { kind: "investor" });
    const shelved = await company("Shelved Inc", { dealStage: "met", dealStageSince: ago(3), archivedAt: ago(1) });
    const ref = async (fullName: string, companyId?: string) => (await getPerson(await person(fullName, { companyId }), NOW))?.companyRef;
    expect(await ref("Priya Shah", acme)).toEqual({ id: acme, name: "Acme Robotics", kind: "startup", dealStage: "diligence" });
    expect(await ref("Ben Beacon", beacon)).toEqual({ id: beacon, name: "Beacon Capital", kind: "investor", dealStage: null });
    expect(await ref("Sam Shelved", shelved)).toEqual({ id: shelved, name: "Shelved Inc", kind: "startup", dealStage: null });
    expect(await ref("Solo Angel")).toBeNull();
  });
});

describe("one owner at a time (VC-8)", () => {
  it("no read returns another owner's company, people or conversations", async () => {
    const db = getDb();
    const mine = await company("Acme Robotics", { dealStage: "new", dealStageSince: ago(2), sector: "Robotics" });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: mine, createdAt: ago(10) });
    await talk(priya, "meeting", ago(5), "Mine");
    const [theirs] = await db
      .insert(companies)
      .values({ userId: OTHER, name: "Their Robotics", kind: "startup", sector: "Robotics", dealStage: "diligence", dealStageSince: ago(1), sourcePersonId: priya })
      .returning({ id: companies.id });
    const [their] = await db.insert(people).values({ userId: OTHER, fullName: "Theo Theirs", roles: ["founder"], companyId: theirs.id }).returning({ id: people.id });
    await talk(their.id, "meeting", ago(1), "Theirs", OTHER);
    // Links that should never exist: their person on my company (added first, a founder), and my person on theirs.
    const [intruder] = await db.insert(people).values({ userId: OTHER, fullName: "Ivy Intruder", roles: ["founder"], companyId: mine, createdAt: ago(90) }).returning({ id: people.id });
    await talk(intruder.id, "call", ago(1), "Not mine", OTHER);
    const stray = await person("Stray Link", { companyId: theirs.id });

    // As the owner: only my company, counted and led by my people, with my conversations.
    expect(await listCompanies({ archived: true })).toEqual([expect.objectContaining({ id: mine, peopleCount: 1, lastContactAt: ago(5) })]);
    expect(await listCompanies({ q: "robotics" })).toHaveLength(1);
    expect((await listCompaniesForPicker()).map((c) => c.id)).toEqual([mine]);
    expect(await getCompany(theirs.id, all, NOW)).toBeNull();
    const detail = (await getCompany(mine, all, NOW))!;
    expect(detail.people.map((p) => p.id)).toEqual([priya]);
    expect(detail.timeline.map((t) => t.summary)).toEqual(["Mine"]);
    expect(detail.lead).toEqual({ id: priya, name: "Priya Shah" });
    expect((await dealsBoard(all, NOW)).map((r) => [r.companyId, r.lead?.id])).toEqual([[mine, priya]]);
    expect(section(await dealFlowText(all, NOW), "New")).toEqual(["Acme Robotics · Robotics"]);
    expect(await dealFlowText(all, NOW)).not.toContain("Their Robotics");
    expect((await getPerson(stray, NOW))?.companyRef).toBeNull();

    // As the other owner: only theirs, and my person is not named as who sent their deal.
    actAs(OTHER);
    expect((await listCompanies({ archived: true })).map((c) => c.id)).toEqual([theirs.id]);
    expect((await listCompaniesForPicker()).map((c) => c.id)).toEqual([theirs.id]);
    expect(await getCompany(mine, all, NOW)).toBeNull();
    expect(await getCompany(theirs.id, all, NOW)).toMatchObject({ source: null, lead: { id: their.id }, people: [{ id: their.id }], timeline: [{ summary: "Theirs" }] });
    expect(await dealsBoard(all, NOW)).toEqual([expect.objectContaining({ companyId: theirs.id, source: null, lead: { id: their.id, name: "Theo Theirs" } })]);
    expect(await dealFlowText(all, NOW)).toBe("Deal flow, week of Dec 21\n\nMoved (1)\n- Their Robotics → Diligence");
    expect((await getPerson(intruder.id, NOW))?.companyRef).toBeNull();
  });
});
