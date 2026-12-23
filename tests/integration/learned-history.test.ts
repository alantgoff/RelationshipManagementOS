import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { followUps, interactions, people } from "@/db/schema";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { setCadence } from "@/server/actions/cadence";
import { logInteraction } from "@/server/actions/interactions";
import { advanceLpStage, createPerson, updatePerson } from "@/server/actions/people";
import { createReminder } from "@/server/actions/reminders";
import { updateSettings } from "@/server/actions/settings";
import { getDashboard } from "@/server/queries/dashboard";
import { learnedFor } from "@/server/queries/history";
import { contactSnapshots, thisWeek } from "@/server/queries/next-steps";
import { listPeople } from "@/server/queries/people";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0005 end to end: what the loaders read from the owner's log reaches the
 * decision model and This week. History is backdated in the database, since
 * the app stamps every save with the present.
 */

const OWNER = "history-user";
const all = featuresAt(MAX_LEVEL);
const DAY_MS = 86_400_000;
/** Six meetings three weeks apart, then silence since the last one. */
const EVERY_THREE_WEEKS = [155, 134, 113, 92, 71, 50];

// One moment per test, so a run that straddles midnight still counts whole days.
let now: Date;
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  now = new Date();
});
afterAll(teardownDb);

async function met(personId: string, daysBack: number[], userId = OWNER): Promise<void> {
  await getDb()
    .insert(interactions)
    .values(daysBack.map((n) => ({ userId, personId, type: "meeting" as const, summary: "Met", occurredAt: ago(n), createdAt: ago(n) })));
}

/** When the schedule last really changed (null: no change on file). A freshly set one is deliberately not second-guessed from older history. */
async function scheduleSetAt(personId: string, at: Date | null): Promise<void> {
  await getDb().update(people).set({ cadenceSetAt: at }).where(eq(people.id, personId));
}

const week = async () => thisWeek(await getDashboard(undefined, now), all, now);

describe("learned signals from the log (spec 0005)", () => {
  it("someone with no schedule who has gone quiet by their own rhythm is on This week (LS-3)", async () => {
    const { id } = await createPerson({ fullName: "Rosa Rhythm", roles: [] });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, ago(200));

    const { rows, steps } = await week();
    expect(rows.map((p) => p.fullName)).toEqual(["Rosa Rhythm"]);
    expect(rows[0].health).toBe("no_cadence");
    expect(steps.get(id)).toMatchObject([
      {
        kind: "slipping",
        title: "Reach out",
        why: "It's been 50 days; you two usually talk about every 3 weeks.",
        urgency: "soon",
        score: 48,
        learnedNote: "You two usually talk about every 3 weeks.",
      },
      { kind: "set_cadence", title: "Keep in touch every 3 weeks", suggestedCadence: { days: 21, label: "every 3 weeks" } },
    ]);
  });

  it("stays on This week when an old promise leads instead of 'Reach out'", async () => {
    const { id } = await createPerson({ fullName: "Rosa Rhythm", roles: [] });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, ago(200));
    // Promised 71 days ago with no date: too old to come up by itself, but a better thing to say than "Reach out".
    const [meeting] = await getDb().select({ id: interactions.id }).from(interactions).where(eq(interactions.personId, id)).orderBy(interactions.occurredAt).offset(4).limit(1);
    await getDb().insert(followUps).values({ userId: OWNER, interactionId: meeting.id, description: "Send the reading list" });

    const { rows, steps } = await week();
    expect(rows.map((p) => p.fullName)).toEqual(["Rosa Rhythm"]);
    expect(steps.get(id)?.[0]).toMatchObject({ kind: "open_promise", title: "Send the reading list", urgency: "soon", score: 49, slipping: true, learnedNote: "You two usually talk about every 3 weeks." });
    expect(steps.get(id)?.map((s) => s.kind)).toEqual(["open_promise", "set_cadence"]);
  });

  it("a schedule changed today is not second-guessed from older history", async () => {
    const { id } = await createPerson({ fullName: "Rosa Rhythm", roles: [] });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, now);

    const { rows, steps } = await week();
    expect(rows).toEqual([]);
    expect(steps.get(id)?.map((s) => [s.kind, s.title])).toEqual([["set_cadence", "Decide how often to keep in touch"]]);
  });

  it("an edit that leaves the schedule alone keeps a slipping person on This week", async () => {
    const { id } = await createPerson({ fullName: "Rosa Rhythm", roles: [] });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, ago(200));
    expect((await week()).rows.map((p) => p.fullName)).toEqual(["Rosa Rhythm"]);

    // The owner adds the address they are about to write to: the record is edited, the schedule is not.
    await updatePerson(id, { fullName: "Rosa Rhythm", roles: [], email: "rosa@example.com" });
    const [saved] = await getDb().select().from(people).where(eq(people.id, id));
    expect(saved.updatedAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
    expect(saved).toMatchObject({ email: "rosa@example.com", cadenceDays: null, cadenceSetAt: ago(200) });

    const { rows, steps } = await week();
    expect(rows.map((p) => p.fullName)).toEqual(["Rosa Rhythm"]);
    expect(steps.get(id)?.[0]).toMatchObject({ kind: "slipping", why: "It's been 50 days; you two usually talk about every 3 weeks." });
  });

  it("on a schedule: saving the form with a new email keeps the learned reading, and a real change of schedule drops it", async () => {
    // A 90-day schedule set long ago; since then they have met every three weeks, and it has now been 50 days.
    const { id } = await createPerson({ fullName: "Rosa Rhythm", roles: [], cadenceDays: 90 });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, ago(200));
    const slipping = { kind: "slipping", why: "It's been 50 days; you two usually talk about every 3 weeks.", learnedNote: "You two usually talk about every 3 weeks." };
    const listed = async () => {
      const { rows, steps } = await week();
      expect(rows.map((p) => [p.fullName, p.health])).toEqual([["Rosa Rhythm", "warm"]]);
      expect(steps.get(id)?.[0]).toMatchObject(slipping);
    };
    await listed();

    // The form saves the whole record: a new email, the same schedule.
    await updatePerson(id, { fullName: "Rosa Rhythm", roles: [], cadenceDays: 90, email: "rosa@example.com" });
    expect((await getDb().select().from(people).where(eq(people.id, id)))[0]).toMatchObject({ email: "rosa@example.com", cadenceDays: 90, cadenceSetAt: ago(200) });
    await listed();

    // A tap that sets the schedule she already has is no change either.
    expect(await setCadence(id, 90, 90)).toEqual({ changed: false, cadenceDays: 90 });
    await listed();

    // A real change: the owner has just said how often, so the older history is not held against it.
    expect(await setCadence(id, 90, 60)).toEqual({ changed: true, cadenceDays: 60 });
    const [saved] = await getDb().select().from(people).where(eq(people.id, id));
    expect(saved.cadenceSetAt!.getTime()).toBeGreaterThanOrEqual(now.getTime());
    const { rows, steps } = await week();
    expect(rows).toEqual([]);
    expect(steps.get(id)?.map((s) => [s.kind, s.learned, s.learnedNote])).toEqual([["all_good", undefined, undefined]]);
  });

  it("a record added today with its history filled in is not trusted yet: the day it was added stands in for a schedule change", async () => {
    const { id } = await createPerson({ fullName: "Nell New", roles: [] });
    await met(id, EVERY_THREE_WEEKS);
    await scheduleSetAt(id, null);

    const today = await week();
    expect(today.rows).toEqual([]);
    expect(today.steps.get(id)?.map((s) => [s.kind, s.title])).toEqual([["set_cadence", "Decide how often to keep in touch"]]);

    // The same record, had it been on file while that history happened.
    await getDb().update(people).set({ createdAt: ago(200) }).where(eq(people.id, id));
    const onFile = await week();
    expect(onFile.rows.map((p) => p.fullName)).toEqual(["Nell New"]);
    expect(onFile.steps.get(id)?.[0]).toMatchObject({ kind: "slipping", learnedNote: "You two usually talk about every 3 weeks." });
  });

  it("never reads another owner's log", async () => {
    const mine = await createPerson({ fullName: "Mine", roles: [] });
    await met(mine.id, EVERY_THREE_WEEKS);
    actAs("someone-else");
    const theirs = await createPerson({ fullName: "Theirs", roles: [] });
    await met(theirs.id, EVERY_THREE_WEEKS, "someone-else");

    // Even when handed the other owner's person, each caller learns only from their own log.
    const base = [mine, theirs].map((p) => ({ id: p.id, cadenceSetAt: ago(200), createdAt: ago(300), lpStageSince: null }));
    const nothing = { contactDays: 0, rhythm: null, gapsSinceEdit: 0, deepSinceStage: null, lastTalkAt: null };
    const learnt = { contactDays: 6, rhythm: { days: 21, gaps: 5 }, gapsSinceEdit: 5, deepSinceStage: null, lastTalkAt: expect.any(Date) };
    expect(Object.fromEntries(await learnedFor(base, now, "UTC"))).toEqual({ [mine.id]: nothing, [theirs.id]: learnt });
    actAs(OWNER);
    expect(Object.fromEntries(await learnedFor(base, now, "UTC"))).toEqual({ [mine.id]: learnt, [theirs.id]: nothing });
  });

  it("reads the log in the owner's timezone", async () => {
    // Edited at 03:00 UTC on Oct 8 (still Oct 7 in New York), then met at 20:00 UTC that day.
    now = new Date("2026-11-27T14:30:00Z");
    const lastMet = new Date("2026-10-08T20:00:00Z");
    const { id } = await createPerson({ fullName: "Tess Zone", roles: [] });
    await getDb()
      .insert(interactions)
      .values([0, 21, 42, 63, 84, 105].map((n) => ({ userId: OWNER, personId: id, type: "call" as const, summary: "Call", occurredAt: new Date(lastMet.getTime() - n * DAY_MS) })));
    await scheduleSetAt(id, new Date("2026-10-08T03:00:00Z"));

    const learned = async () => (await contactSnapshots(await listPeople({ sort: "name" }, now), now)).get(id)?.learned;
    await updateSettings({ timezone: "America/New_York", defaultCadences: {} });
    expect(await learned()).toMatchObject({ rhythm: { days: 21, gaps: 5 }, gapsSinceEdit: 1 });
    await updateSettings({ timezone: "UTC", defaultCadences: {} });
    expect(await learned()).toMatchObject({ rhythm: { days: 21, gaps: 5 }, gapsSinceEdit: 0 });
  });

  it("a schedule suggested from the log is set in one tap, and the fresh edit is then left alone (LS-4)", async () => {
    const { id } = await createPerson({ fullName: "Sol Steady", roles: [] });
    await met(id, [244, 199, 154, 109, 64]);
    await scheduleSetAt(id, ago(300));

    const before = await week();
    expect(before.rows).toEqual([]);
    const suggestion = before.steps.get(id)?.[0];
    expect(suggestion).toMatchObject({
      kind: "set_cadence",
      title: "Keep in touch every 6 weeks",
      why: "No schedule set; you two usually talk about every 6 weeks.",
      suggestedCadence: { days: 45, label: "every 6 weeks" },
    });

    expect(await setCadence(id, null, suggestion!.suggestedCadence!.days)).toEqual({ changed: true, cadenceDays: 45 });
    const after = await week();
    expect(after.rows.map((p) => [p.fullName, p.health])).toEqual([["Sol Steady", "due"]]);
    expect(after.steps.get(id)?.map((s) => [s.kind, s.why])).toEqual([["reach_out", "It's been about 2 months; you aim for every 45 days."]]);
  });

  it("an undated promise comes up once it is a week old, not before (LS-7)", async () => {
    const olga = await createPerson({ fullName: "Olga Old", roles: [], cadenceDays: 90 });
    const rene = await createPerson({ fullName: "Rene Recent", roles: [], cadenceDays: 90 });
    await logInteraction({ personId: olga.id, type: "call", summary: "Call", occurredAt: ago(10), followUps: [{ description: "send the memo" }] });
    await logInteraction({ personId: rene.id, type: "call", summary: "Call", occurredAt: ago(3), followUps: [{ description: "send the deck" }] });

    const snaps = await contactSnapshots(await listPeople({ sort: "name" }, now), now);
    expect(snaps.get(olga.id)?.openFollowUps).toEqual([{ id: expect.any(String), description: "send the memo", dueAt: null, madeAt: ago(10) }]);

    const { rows, steps } = await week();
    expect(rows.map((p) => p.fullName)).toEqual(["Olga Old"]);
    expect(steps.get(olga.id)?.[0]).toMatchObject({ kind: "open_promise", title: "Send the memo", why: "You promised this 10 days ago, with no date set.", urgency: "soon", score: 60 });
    expect(steps.get(rene.id)?.[0]).toMatchObject({ kind: "open_promise", title: "Send the deck", why: "You promised this, with no date set.", urgency: "later", score: 30 });
  });

  it("an LP met since Intro made is caught up to First meeting, and moving the stage restores the playbook (LS-8)", async () => {
    const { id } = await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], lpStage: "intro_made" });
    await getDb().update(people).set({ lpStageSince: ago(20) }).where(eq(people.id, id));
    await logInteraction({ personId: id, type: "meeting", summary: "Coffee", occurredAt: ago(12) });

    const snap = (await contactSnapshots(await listPeople({ sort: "name" }, now), now)).get(id);
    expect(snap).toMatchObject({ lpStageSince: ago(20), learned: { deepSinceStage: { count: 1, lastAt: ago(12) } } });

    const before = await week();
    expect(before.rows.map((p) => p.fullName)).toEqual(["Priya Patel"]);
    expect(before.steps.get(id)?.[0]).toMatchObject({
      kind: "advance_lp",
      title: "Send the deck and offer data room access",
      why: "You met or spoke 12 days ago, but the stage still says Intro made.",
      nextStage: "first_meeting",
      score: 70,
      learned: true,
    });

    expect(await advanceLpStage(id, "intro_made", "first_meeting")).toEqual({ moved: true, stage: "first_meeting" });
    const step = (await week()).steps.get(id)?.[0];
    expect(step).toMatchObject({
      kind: "advance_lp",
      title: "Send the deck and offer data room access",
      why: "In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.",
      nextStage: "data_room",
      score: 70,
    });
    expect(step?.learned).toBeUndefined();
  });

  it("a stuck stage adds a row to This week until the owner has a plan (LS-8)", async () => {
    const { id } = await createPerson({ fullName: "Sana Soft", roles: ["prospective_lp"], lpStage: "soft_commit" });
    await getDb().update(people).set({ lpStageSince: ago(42) }).where(eq(people.id, id));
    await logInteraction({ personId: id, type: "email", summary: "Checked in", occurredAt: ago(5) });

    const stuck = await week();
    expect(stuck.rows.map((p) => p.fullName)).toEqual(["Sana Soft"]);
    expect(stuck.steps.get(id)?.[0]).toMatchObject({
      kind: "advance_lp",
      title: "Send subscription docs with a closing date",
      why: "At Soft commit for at least 42 days; you last spoke 5 days ago. Next milestone: Committed.",
      urgency: "soon",
      score: 62,
    });

    await createReminder({ personId: id, reason: "Chase the docs", dueAt: new Date(now.getTime() + 3 * DAY_MS) });
    const planned = await week();
    expect(planned.rows).toEqual([]);
    expect(planned.steps.get(id)?.[0]).toMatchObject({ kind: "raise_next", title: "Send subscription docs and confirm the amount", score: 20 });
  });
});
