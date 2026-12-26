import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { gatherBriefData } from "@/agent/brief";
import { companies, followUps, interactions, people } from "@/db/schema";
import type { DealStage, InteractionType } from "@/domain/enums";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { createPerson } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { getDashboard } from "@/server/queries/dashboard";
import { ownerCapacity } from "@/server/queries/history";
import { thisWeek } from "@/server/queries/next-steps";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0005 §3 end to end: This week sized to the owner's real week, and a
 * long first-day list folded. The clock is fixed so the weeks never move, and
 * the log is written straight to the database with `created_at` backdated: a
 * pace only counts once the owner has been logging for five weeks.
 */

const OWNER = "focus-user";
const all = featuresAt(MAX_LEVEL);
const DAY_MS = 86_400_000;
/** A Wednesday: this week began two days ago. */
const NOW = new Date("2026-06-17T15:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

/** A conversation saved on the day it happened. Returns its id. */
async function talked(personId: string, daysBack: number, o: { type?: InteractionType; userId?: string } = {}): Promise<string> {
  const [row] = await getDb()
    .insert(interactions)
    .values({ userId: o.userId ?? OWNER, personId, type: o.type ?? "call", summary: "Talked", occurredAt: ago(daysBack), createdAt: ago(daysBack) })
    .returning({ id: interactions.id });
  return row.id;
}

/** Three people talked to every Wednesday for the six weeks before this one: a typical week of 3, so a focus of 4. */
async function seedPace(userId = OWNER): Promise<string[]> {
  const ids: string[] = [];
  for (const name of ["Regular A", "Regular B", "Regular C"]) {
    const { id } = await createPerson({ fullName: name, roles: [] });
    for (const daysBack of [7, 14, 21, 28, 35, 42]) await talked(id, daysBack, { userId });
    ids.push(id);
  }
  return ids;
}

/** `count` people due by a 90-day schedule, last talked to before the weeks the pace is read from. */
async function seedDue(count: number): Promise<{ id: string; lastTalk: string }[]> {
  const due: { id: string; lastTalk: string }[] = [];
  for (let n = 1; n <= count; n++) {
    const { id } = await createPerson({ fullName: `Due ${n}`, roles: [], cadenceDays: 90 });
    due.push({ id, lastTalk: await talked(id, 100) });
  }
  return due;
}

async function seedNew(count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 1; n <= count; n++) ids.push((await createPerson({ fullName: `New ${n}`, roles: [], cadenceDays: 30 })).id);
  return ids;
}

const week = async (opts?: { fold?: boolean }) => thisWeek(await getDashboard(undefined, NOW), all, NOW, opts);
const names = (rows: { fullName: string }[]) => rows.map((p) => p.fullName);
const dueNames = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Due ${from + i}`);

describe("This week sized to the owner's week (spec 0005 §3)", () => {
  it("leads with as many people as the owner usually reaches, plus one; the rest can wait (LS-5)", async () => {
    await seedPace();
    await seedDue(9);
    expect(await ownerCapacity(NOW, "UTC")).toEqual({ typical: 3, focusSize: 4, reachedThisWeek: 0 });

    const w = await week();
    expect(names(w.rows)).toEqual(dueNames(1, 4));
    expect(names(w.later)).toEqual(dueNames(5, 9));
    expect(w.laterLabel).toBe("5 more can wait");
    expect(w.note).toBe("You usually reach about 3 people a week. Start with these 4; 5 more can wait.");
    // Folded rows keep their steps, so they render like any other row.
    expect(w.later.every((p) => w.steps.get(p.id)?.[0].kind === "reach_out")).toBe(true);
  });

  it("a view that passes fold: false lists everyone", async () => {
    await seedPace();
    await seedDue(9);
    const w = await week({ fold: false });
    expect(names(w.rows)).toEqual(dueNames(1, 9));
    expect(w).toMatchObject({ later: [], laterLabel: null, note: null });
  });

  it("never folds a must-do: five overdue promises all stay, though the week is sized for four", async () => {
    await seedPace();
    const due = await seedDue(9);
    // Due 5 owes the oldest promise and Due 1 the newest, so Due 1 ranks last of the five.
    await getDb()
      .insert(followUps)
      .values(due.slice(0, 5).map((p, i) => ({ userId: OWNER, interactionId: p.lastTalk, description: "Send the memo", dueAt: ago(i + 1) })));

    const w = await week();
    expect(names(w.rows)).toEqual(["Due 5", "Due 4", "Due 3", "Due 2", "Due 1"]);
    expect(w.steps.get(due[0].id)?.[0]).toMatchObject({ kind: "keep_promise", urgency: "now", score: 101 });
    expect(names(w.later)).toEqual(dueNames(6, 9));
    expect(w.laterLabel).toBe("4 more can wait");
    expect(w.note).toBe("You usually reach about 3 people a week. Start with these 5; 4 more can wait.");
  });

  it("never folds a deal that is late in the pipeline or that someone sent; an early deal's nudge is sized with the week", async () => {
    await seedPace();
    await seedDue(9);
    const founder = async (fullName: string, company: string): Promise<string> => {
      const { id } = await createPerson({ fullName, company, roles: ["founder"] });
      // Known for a while, so nobody here is a first contact.
      await talked(id, 100, { type: "email" });
      const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
      return row.companyId!;
    };
    const at = (companyId: string, dealStage: DealStage, days: number, sourcePersonId?: string) =>
      getDb().update(companies).set({ dealStage, dealStageSince: ago(days), sourcePersonId }).where(eq(companies.id, companyId));
    const leo = await createPerson({ fullName: "Leo Park", roles: ["deal_source"] });
    await talked(leo.id, 100);

    await at(await founder("Tess Term", "Tern"), "term_sheet", 4);
    await at(await founder("Tia Two", "Twofold"), "term_sheet", 3);
    await at(await founder("Pat Partner", "Parallax"), "partner_meeting", 5);
    await at(await founder("Ines Intro", "Inlet"), "new", 2, leo.id);
    // Leo also sent Larkspur, which became an investment two days ago: the thank-you is his step.
    const [larkspur] = await getDb().insert(companies).values({ userId: OWNER, name: "Larkspur", kind: "portfolio", sourcePersonId: leo.id }).returning({ id: companies.id });
    await at(larkspur.id, "won", 2, leo.id);
    // Two weeks at Met with no decision: urgent, but an early deal's nudge is sized with the week like a reach-out.
    await at(await founder("Dee Decide", "Dovetail"), "met", 14);

    const w = await week();
    const top = (name: string) => w.steps.get([...w.rows, ...w.later].find((p) => p.fullName === name)!.id)?.[0];
    expect(top("Tess Term")).toMatchObject({ kind: "deal", urgency: "now", score: 88 });
    expect(top("Ines Intro")).toMatchObject({ kind: "deal", title: "Take Leo's intro to Inlet", urgency: "now", score: 84 });
    expect(top("Pat Partner")).toMatchObject({ kind: "deal", urgency: "now", score: 82 });
    expect(top("Leo Park")).toMatchObject({ kind: "source_loop", urgency: "now", score: 80 });
    expect(top("Dee Decide")).toMatchObject({ kind: "deal", urgency: "now", score: 76 });
    // Five must-dos in a week sized for four: all five lead, and nothing else does.
    expect(names(w.rows).sort()).toEqual(["Ines Intro", "Leo Park", "Pat Partner", "Tess Term", "Tia Two"]);
    expect(names(w.later)).toEqual(["Dee Decide", ...dueNames(1, 9)]);
    expect(w.note).toBe("You usually reach about 3 people a week. Start with these 5; 10 more can wait.");

    // The Deals page lists Dovetail as waiting on the owner, so the brief says a folded row is a deal.
    await setShowAllFeatures(true);
    const brief = await gatherBriefData(OWNER, NOW, "UTC");
    expect(brief.closing).toBe("2 more to start with; 10 can wait. 1 of those is a deal waiting on you.");
  });

  it("never folds a promise due tomorrow that leads a long-quiet person's row as urgent now", async () => {
    await seedPace();
    // Eight people long cold on a two-week schedule outrank everyone else and would fill a week sized for four.
    for (let n = 1; n <= 8; n++) await talked((await createPerson({ fullName: `Cold ${n}`, roles: [], cadenceDays: 14 })).id, 100);
    const owedTomorrow = async (fullName: string, cadenceDays: number): Promise<string> => {
      const { id } = await createPerson({ fullName, roles: [], cadenceDays });
      await getDb().insert(followUps).values({ userId: OWNER, interactionId: await talked(id, 100), description: "Send the deck", dueAt: ago(-1) });
      return id;
    };
    // Both are owed the same thing tomorrow: Pia is long past a two-month schedule, Dee only just due by a quarterly one.
    const pia = await owedTomorrow("Pia Promise", 60);
    const dee = await owedTomorrow("Dee Due", 90);

    const w = await week();
    expect(w.steps.get(pia)?.[0]).toMatchObject({ kind: "promise_soon", title: "Send the deck", urgency: "now", score: 65 });
    expect(w.steps.get(dee)?.[0]).toMatchObject({ kind: "promise_soon", title: "Send the deck", urgency: "soon", score: 65 });
    // Pia ranks ninth and still leads; Dee's promise is not urgent now, so it can wait like any other row.
    expect(names(w.rows)).toEqual(["Cold 1", "Cold 2", "Cold 3", "Pia Promise"]);
    expect(names(w.later)).toEqual(["Cold 4", "Cold 5", "Cold 6", "Cold 7", "Cold 8", "Dee Due"]);
    expect(w.laterLabel).toBe("6 more can wait");
  });

  it("counts the people already reached this week against the focus", async () => {
    const regulars = await seedPace();
    await seedDue(9);
    for (const id of regulars) await talked(id, 1);
    // A note is not a conversation, and someone archived since was still reached.
    await talked((await createPerson({ fullName: "Noted", roles: [] })).id, 1, { type: "note" });
    await getDb().update(people).set({ archivedAt: NOW }).where(eq(people.id, regulars[0]));
    expect(await ownerCapacity(NOW, "UTC")).toEqual({ typical: 3, focusSize: 4, reachedThisWeek: 3 });

    const w = await week();
    expect(names(w.rows)).toEqual(dueNames(1, 2));
    expect(w.laterLabel).toBe("7 more can wait");
    expect(w.note).toBe("You've reached 3 people this week, about your usual. 2 still need you; 7 more can wait.");
  });

  it("does not take a history saved ten days ago for a measured pace", async () => {
    await seedPace();
    await seedDue(9);
    await getDb().update(interactions).set({ createdAt: ago(10) });
    expect(await ownerCapacity(NOW, "UTC")).toBeNull();

    const w = await week();
    expect(names(w.rows)).toEqual(dueNames(1, 9));
    expect(w).toMatchObject({ later: [], laterLabel: null, note: null });
  });

  it("measures each owner's pace from their own log only", async () => {
    actAs("someone-else");
    await seedPace("someone-else");
    expect(await ownerCapacity(NOW, "UTC")).toMatchObject({ typical: 3 });
    actAs(OWNER);
    await seedDue(9);
    expect(await ownerCapacity(NOW, "UTC")).toBeNull();
    // Nor does the other owner's months of logging vouch for a history this one saved ten days ago.
    await seedPace();
    await getDb().update(interactions).set({ createdAt: ago(10) }).where(eq(interactions.userId, OWNER));
    expect(await ownerCapacity(NOW, "UTC")).toBeNull();
    expect((await week()).later).toEqual([]);
  });
});

describe("the first-day fold (spec 0005 §3, LS-10)", () => {
  it("nine people with nothing logged: five lead, four fold", async () => {
    await seedNew(9);
    expect(await ownerCapacity(NOW, "UTC")).toBeNull();

    const w = await week();
    expect(names(w.rows)).toEqual(["New 1", "New 2", "New 3", "New 4", "New 5"]);
    expect(names(w.later)).toEqual(["New 6", "New 7", "New 8", "New 9"]);
    expect(w.laterLabel).toBe("4 people you haven't logged anything with yet");
    expect(w.note).toBeNull();
    expect((await week({ fold: false })).rows).toHaveLength(9);
  });

  it("leaves every other row where it was", async () => {
    await seedNew(9);
    const { id: cold } = await createPerson({ fullName: "Carla Cold", roles: [], cadenceDays: 30 });
    await talked(cold, 100);

    const w = await week();
    expect(names(w.rows)).toEqual(["Carla Cold", "New 1", "New 2", "New 3", "New 4", "New 5"]);
    expect(names(w.later)).toEqual(["New 6", "New 7", "New 8", "New 9"]);
  });

  it("seven people with nothing logged are all listed, as before", async () => {
    await seedNew(7);
    const w = await week();
    expect(names(w.rows)).toEqual(["New 1", "New 2", "New 3", "New 4", "New 5", "New 6", "New 7"]);
    expect(w).toMatchObject({ later: [], laterLabel: null, note: null });
    expect(w.rows).toEqual((await week({ fold: false })).rows);
  });

  it("someone new with a fresh intro to answer is a must-do, not one of the new rows", async () => {
    const fresh = await seedNew(8);
    const eightNew = await week();
    expect(eightNew.rows).toHaveLength(5);
    expect(eightNew.laterLabel).toBe("3 people you haven't logged anything with yet");

    const { id: introducer } = await createPerson({ fullName: "Ivy Intro", roles: [], cadenceDays: 30 });
    await getDb()
      .insert(interactions)
      .values({ userId: OWNER, personId: introducer, type: "intro", summary: "Intro to New 8", occurredAt: ago(1), createdAt: ago(1), introducedPersonId: fresh[7] });

    const w = await week();
    expect(w.steps.get(fresh[7])?.[0]).toMatchObject({ kind: "meet_intro", urgency: "now" });
    expect(names(w.rows)).toEqual(["New 8", "New 1", "New 2", "New 3", "New 4", "New 5", "New 6", "New 7"]);
    expect(w.later).toEqual([]);
  });
});
