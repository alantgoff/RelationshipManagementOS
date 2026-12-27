import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, interactions, people, type NewCompany, type NewPerson } from "@/db/schema";
import type { InteractionType } from "@/domain/enums";
import { contactSnapshots } from "@/server/queries/next-steps";
import { listPeople } from "@/server/queries/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0007 section 3, the loader: which contact carries a company's deal, what
 * the deal knows about the whole company, and who is credited with sending it.
 * Rows are written directly, so these reads do not depend on how a company
 * comes to be linked or a deal comes to move.
 */

const OWNER = "deals-user";
const OTHER = "someone-else";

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

async function talk(personId: string, type: InteractionType, at: Date, userId = OWNER): Promise<void> {
  await getDb().insert(interactions).values({ userId, personId, type, occurredAt: at, summary: type });
}

/** Snapshots for everyone the owner has, archived people included. */
const snapshots = async () => contactSnapshots(await listPeople({ sort: "name", includeArchived: true }));

describe("deal snapshots: the lead contact", () => {
  it("is the first founder by date added, skipping an archived one; colleagues carry no deal", async () => {
    const acme = await company("Acme Robotics", { dealStage: "met", dealStageSince: daysAgo(5) });
    const gone = await person("Gail Gone", { roles: ["founder"], companyId: acme, createdAt: daysAgo(90), archivedAt: daysAgo(10) });
    const omar = await person("Omar Ops", { roles: ["operator"], companyId: acme, createdAt: daysAgo(80) });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme, createdAt: daysAgo(60) });
    const lena = await person("Lena Later", { roles: ["operator", "founder"], companyId: acme, createdAt: daysAgo(30) });

    const snaps = await snapshots();
    expect(snaps.get(priya)?.deal).toMatchObject({ companyId: acme, company: "Acme Robotics", stage: "met", stageSince: expect.any(Date), revisitOn: null, sourceName: null });
    for (const id of [gone, omar, lena]) expect(snaps.get(id)?.deal).toBeNull();
    for (const id of [gone, omar, priya, lena]) expect(snaps.get(id)?.sourced).toEqual([]);
  });

  it("is decided from everyone at the company, not from who was asked about", async () => {
    const acme = await company("Acme Robotics", { dealStage: "new", dealStageSince: daysAgo(1) });
    const omar = await person("Omar Ops", { roles: ["operator"], companyId: acme, createdAt: daysAgo(80) });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme, createdAt: daysAgo(60) });
    const everyone = await listPeople({ sort: "name" });
    const only = async (id: string) => (await contactSnapshots(everyone.filter((p) => p.id === id))).get(id)?.deal;
    expect(await only(omar)).toBeNull();
    expect(await only(priya)).toMatchObject({ companyId: acme, stage: "new" });
  });

  it("is the first person added when nobody there is a founder, again skipping the archived", async () => {
    const loom = await company("Loom Labs", { dealStage: "diligence", dealStageSince: daysAgo(12) });
    const left = await person("Lou Left", { roles: [], companyId: loom, createdAt: daysAgo(50), archivedAt: daysAgo(3) });
    const zed = await person("Zed Second", { roles: ["operator"], companyId: loom, createdAt: daysAgo(10) });
    const ana = await person("Ana First", { roles: [], companyId: loom, createdAt: daysAgo(20) });

    const snaps = await snapshots();
    expect(snaps.get(ana)?.deal).toMatchObject({ companyId: loom, stage: "diligence" });
    expect(snaps.get(zed)?.deal).toBeNull();
    expect(snaps.get(left)?.deal).toBeNull();
  });

  it("gives no deal to a company that is archived or has no deal stage", async () => {
    const shelved = await company("Shelved Inc", { dealStage: "diligence", dealStageSince: daysAgo(4), archivedAt: daysAgo(1) });
    const plain = await company("Plain Co");
    const sam = await person("Sam Shelved", { roles: ["founder"], companyId: shelved });
    const pat = await person("Pat Plain", { roles: ["founder"], companyId: plain });
    const solo = await person("Solo Angel", { roles: ["co_investor"] });

    const snaps = await snapshots();
    for (const id of [sam, pat, solo]) expect(snaps.get(id)).toMatchObject({ deal: null, sourced: [] });
  });
});

describe("deal snapshots: what the deal knows about the company", () => {
  const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 10, day, hour));

  it("reads the last conversation and the last meeting or call across everyone there", async () => {
    const acme = await company("Acme Robotics", { dealStage: "diligence", dealStageSince: at(1) });
    const elsewhere = await company("Elsewhere", { dealStage: "new", dealStageSince: at(1) });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme, createdAt: at(1) });
    const omar = await person("Omar Ops", { roles: ["operator"], companyId: acme, createdAt: at(2) });
    const gone = await person("Gail Gone", { roles: ["founder"], companyId: acme, createdAt: at(1, 6), archivedAt: at(20) });
    const eve = await person("Eve Elsewhere", { roles: ["founder"], companyId: elsewhere });

    await talk(priya, "email", at(5));
    await talk(priya, "meeting", at(8));
    await talk(omar, "call", at(10));
    // The latest meeting was with a colleague since archived, and the latest word of any kind with a non-lead.
    await talk(gone, "meeting", at(12));
    await talk(omar, "message", at(14));
    await talk(eve, "meeting", at(18));

    const snaps = await snapshots();
    expect(snaps.get(priya)?.deal).toMatchObject({ lastContactAt: at(14), lastMeetingAt: at(12) });
    // The lead's own last contact is still theirs alone.
    expect(snaps.get(priya)?.lastContactAt).toEqual(at(8));
    expect(snaps.get(eve)?.deal).toMatchObject({ lastContactAt: at(18), lastMeetingAt: at(18) });
  });

  it("has no meeting when only email went back and forth, and nothing at all when nothing is logged", async () => {
    const mail = await company("Mail Only", { dealStage: "new", dealStageSince: at(1) });
    const quiet = await company("Quiet Co", { dealStage: "new", dealStageSince: at(1) });
    const mia = await person("Mia Mail", { roles: ["founder"], companyId: mail });
    const quinn = await person("Quinn Quiet", { roles: ["founder"], companyId: quiet });
    await talk(mia, "email", at(3));
    await talk(mia, "message", at(4));

    const snaps = await snapshots();
    expect(snaps.get(mia)?.deal).toMatchObject({ lastContactAt: at(4), lastMeetingAt: null });
    expect(snaps.get(quinn)?.deal).toMatchObject({ lastContactAt: null, lastMeetingAt: null });
  });

  it("a note is a person's last contact but not a conversation with the company: it never answers a deal's step", async () => {
    const solo = await company("Solo Co", { dealStage: "met", dealStageSince: at(1) });
    const sol = await person("Sol Solo", { roles: ["founder"], companyId: solo });
    await talk(sol, "call", at(3));
    await talk(sol, "intro", at(5));
    await talk(sol, "note", at(7));

    const snap = (await snapshots()).get(sol);
    expect(snap?.lastContactAt).toEqual(at(7));
    expect(snap?.deal).toMatchObject({ lastContactAt: at(5), lastMeetingAt: at(3) });
    // Hearing back from someone is a conversation too: the note and the intro they made are neither.
    expect(snap?.lastNonIntroContactAt).toEqual(at(3));
  });

  it("names who sent the deal the way a sentence would, and carries the day to check back", async () => {
    const paul = await person("Dr. Paul Chen", { roles: ["deal_source"] });
    const jo = await person("Joanna Reyes", { preferredName: "Jo", roles: ["co_investor"], archivedAt: at(2) });
    const acme = await company("Acme Robotics", { dealStage: "met", dealStageSince: at(3), sourcePersonId: paul });
    const pine = await company("Pine", { dealStage: "tracking", dealStageSince: at(4), revisitOn: "2027-03-01", sourcePersonId: jo });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme });
    const pia = await person("Pia Pine", { roles: ["founder"], companyId: pine });

    const snaps = await snapshots();
    expect(snaps.get(priya)?.deal).toMatchObject({ company: "Acme Robotics", sourceName: "Paul", stageSince: at(3) });
    // Whoever sent it is still named after being archived.
    expect(snaps.get(pia)?.deal).toMatchObject({ stage: "tracking", revisitOn: "2027-03-01", sourceName: "Jo" });
  });
});

describe("deal snapshots: deals a person sent", () => {
  it("lists their deals at companies that are not archived, most recent move first", async () => {
    const paul = await person("Paul Chen", { roles: ["deal_source"] });
    const joan = await person("Joan Park", { roles: ["deal_source"] });
    const acme = await company("Acme Robotics", { dealStage: "met", dealStageSince: daysAgo(3), sourcePersonId: paul });
    const summit = await company("Summit", { kind: "portfolio", dealStage: "won", dealStageSince: daysAgo(1), sourcePersonId: paul });
    const pine = await company("Pine", { dealStage: "passed", dealStageSince: daysAgo(2), sourcePersonId: joan });
    // Sent by Paul too, but one has no deal and the other is archived.
    await company("No Deal Yet", { sourcePersonId: paul });
    await company("Shelved Inc", { dealStage: "diligence", dealStageSince: daysAgo(1), sourcePersonId: paul, archivedAt: daysAgo(1) });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: acme });

    const snaps = await snapshots();
    expect(snaps.get(paul)?.sourced).toEqual([
      { companyId: summit, company: "Summit", stage: "won", stageSince: expect.any(Date) },
      { companyId: acme, company: "Acme Robotics", stage: "met", stageSince: expect.any(Date) },
    ]);
    expect(snaps.get(joan)?.sourced).toEqual([{ companyId: pine, company: "Pine", stage: "passed", stageSince: expect.any(Date) }]);
    // Sending a deal is not leading it, and leading it is not sending it.
    expect(snaps.get(paul)?.deal).toBeNull();
    expect(snaps.get(priya)?.sourced).toEqual([]);
  });
});

describe("deal snapshots: one owner at a time (VC-8)", () => {
  it("never shows another owner's company, people or conversations", async () => {
    const db = getDb();
    const mine = await company("Acme Robotics", { dealStage: "new", dealStageSince: daysAgo(2) });
    const priya = await person("Priya Shah", { roles: ["founder"], companyId: mine, createdAt: daysAgo(10) });
    const paul = await person("Paul Chen", { roles: ["deal_source"] });

    // The other owner has a company of the same name, further along, with its own founder and history.
    const [theirs] = await db
      .insert(companies)
      .values({ userId: OTHER, name: "Acme Robotics", kind: "startup", dealStage: "term_sheet", dealStageSince: daysAgo(1), sourcePersonId: paul })
      .returning({ id: companies.id });
    const [their] = await db
      .insert(people)
      .values({ userId: OTHER, fullName: "Theo Theirs", roles: ["founder"], companyId: theirs.id, createdAt: daysAgo(20) })
      .returning({ id: people.id });
    await talk(their.id, "meeting", daysAgo(1), OTHER);
    // Links that should never exist: their person on my company, my person on theirs, their log on my founder.
    const [intruder] = await db
      .insert(people)
      .values({ userId: OTHER, fullName: "Ivy Intruder", roles: ["founder"], companyId: mine, createdAt: daysAgo(30) })
      .returning({ id: people.id });
    await talk(intruder.id, "call", daysAgo(1), OTHER);
    await talk(priya, "meeting", daysAgo(1), OTHER);
    const stray = await person("Stray Link", { roles: ["founder"], companyId: theirs.id, createdAt: daysAgo(40) });

    const snaps = await snapshots();
    expect([...snaps.keys()].sort()).toEqual([paul, priya, stray].sort());
    // Mine leads my company, at my stage, with nothing of theirs counted as a conversation.
    expect(snaps.get(priya)?.deal).toMatchObject({ companyId: mine, stage: "new", lastContactAt: null, lastMeetingAt: null, sourceName: null });
    expect(snaps.get(stray)?.deal).toBeNull();
    expect(snaps.get(paul)?.sourced).toEqual([]);

    actAs(OTHER);
    const theirSnaps = await snapshots();
    expect([...theirSnaps.keys()].sort()).toEqual([intruder.id, their.id].sort());
    // Their founder leads their company; my person is neither its lead nor named as who sent it.
    expect(theirSnaps.get(their.id)?.deal).toMatchObject({ companyId: theirs.id, stage: "term_sheet", sourceName: null });
    expect(theirSnaps.get(intruder.id)?.deal).toBeNull();
  });
});
