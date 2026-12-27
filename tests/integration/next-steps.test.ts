import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { pendingActions } from "@/db/schema";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { encrypt } from "@/lib/crypto";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson, setLpStage } from "@/server/actions/people";
import { createReminder, snoozeReminder } from "@/server/actions/reminders";
import { updateSettings } from "@/server/actions/settings";
import { getDashboard } from "@/server/queries/dashboard";
import { contactSnapshots, nextStepsFor, thisWeek } from "@/server/queries/next-steps";
import { listPeople } from "@/server/queries/people";
import { actAs, daysAgo, daysFromNow, resetDb, teardownDb } from "./helpers";

const OWNER = "steps-user";
const all = featuresAt(MAX_LEVEL);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const log = (personId: string, at: Date, extra: Partial<Parameters<typeof logInteraction>[0]> = {}) =>
  logInteraction({ personId, type: "meeting", summary: "Met", occurredAt: at, notes: "", introducedPersonId: null, followUps: [], ...extra });

async function rows() {
  return listPeople({ sort: "name" });
}

describe("next-step snapshots (spec 0004)", () => {
  it("loads promises, effective reminder dates, waiting drafts and both sides of an intro, for this owner only", async () => {
    const leo = await createPerson({ fullName: "Leo Park", preferredName: "Leo", roles: ["deal_source"], cadenceDays: 30 });
    const dana = await createPerson({ fullName: "Dana Lee", roles: ["founder"], cadenceDays: 45 });
    // Leo introduced the owner to Dana 5 days ago, with a promise attached.
    await log(leo.id, daysAgo(5), { type: "intro", summary: "Intro to Dana", introducedPersonId: dana.id, followUps: [{ description: "Send Leo the memo", dueAt: daysAgo(1) }] });
    const r = await createReminder({ personId: dana.id, reason: "Check on the round", dueAt: daysAgo(2) });
    await snoozeReminder(r.id, 7);
    await getDb().insert(pendingActions).values({ userId: OWNER, personId: dana.id, channel: "email", bodyEnc: encrypt("Hi Dana") });

    actAs("someone-else");
    const other = await createPerson({ fullName: "Not Mine", cadenceDays: 7, roles: [] });
    await log(other.id, daysAgo(1), { type: "intro", summary: "x", introducedPersonId: null });
    actAs(OWNER);

    const snaps = await contactSnapshots(await rows());
    expect([...snaps.keys()].sort()).toEqual([dana.id, leo.id].sort());
    const l = snaps.get(leo.id)!;
    expect(l).toMatchObject({ name: "Leo", pendingDrafts: 0, introducedBy: null });
    expect(l.openFollowUps.map((f) => f.description)).toEqual(["Send Leo the memo"]);
    expect(l.introsGiven).toEqual([{ toName: "Dana", at: expect.any(Date), metAt: null }]);
    // What spec 0005's rules read: when the promise was made, and what the log has taught so far.
    expect(l.openFollowUps[0].madeAt).toEqual(l.introsGiven[0].at);
    expect(l.learned).toEqual({ contactDays: 1, rhythm: null, gapsSinceEdit: 0, deepSinceStage: null, lastTalkAt: expect.any(Date) });
    const d = snaps.get(dana.id)!;
    expect(d.introducedBy).toEqual({ name: "Leo", at: expect.any(Date) });
    expect(d.pendingDrafts).toBe(1);
    // A snoozed reminder counts from the end of the snooze.
    expect(d.openReminders[0].dueAt.getTime()).toBeGreaterThan(daysFromNow(6).getTime());

    const steps = await nextStepsFor(await rows(), all);
    expect(steps.get(leo.id)?.[0]).toMatchObject({ kind: "keep_promise", title: "Send Leo the memo" });
    expect(steps.get(dana.id)?.map((s) => s.kind).slice(0, 2)).toEqual(["meet_intro", "send_draft"]);
    expect(steps.get(dana.id)?.map((s) => s.kind)).not.toContain("reminder");
  });

  it("after meeting the introducee, the introducer's step is to close the loop", async () => {
    const leo = await createPerson({ fullName: "Leo Park", roles: ["deal_source"], cadenceDays: 30 });
    const dana = await createPerson({ fullName: "Dana Lee", roles: ["founder"], cadenceDays: 45 });
    await log(leo.id, daysAgo(10), { type: "intro", summary: "Intro to Dana", introducedPersonId: dana.id });
    await log(dana.id, daysAgo(4));
    const steps = await nextStepsFor(await rows(), all);
    expect(steps.get(leo.id)?.[0]).toMatchObject({ kind: "close_intro_loop", title: "Thank Leo and say how it went with Dana" });
    expect(steps.get(dana.id)?.[0].kind).toBe("all_good");
  });

  it("an LP in the raise gets the stage playbook; at level 1 the same person gets a plain nudge", async () => {
    const priya = await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], cadenceDays: 21 });
    await log(priya.id, daysAgo(30));
    await setLpStage(priya.id, "intro_made");
    const full = (await nextStepsFor(await rows(), all)).get(priya.id)!;
    expect(full[0]).toMatchObject({ kind: "advance_lp", title: "Book a first meeting", nextStage: "first_meeting" });
    const plain = (await nextStepsFor(await rows(), featuresAt(1))).get(priya.id)!;
    expect(plain[0]).toMatchObject({ kind: "reach_out", title: "Reach out", generic: true });
  });

  it("an introducer's own intros aren't reporting back, and a meeting logged before the intro counts", async () => {
    const leo = await createPerson({ fullName: "Leo Park", roles: ["deal_source"], cadenceDays: 30 });
    const dana = await createPerson({ fullName: "Dr. Dana Lee", roles: ["founder"], cadenceDays: 45 });
    const kai = await createPerson({ fullName: "Kai Wu", roles: ["founder"], cadenceDays: 45 });
    // The owner met Dana a day before logging Leo's intro to her, then Leo sent another intro (Kai).
    await log(dana.id, daysAgo(9));
    await log(leo.id, daysAgo(8), { type: "intro", summary: "Intro to Dana", introducedPersonId: dana.id });
    await log(leo.id, daysAgo(2), { type: "intro", summary: "Intro to Kai", introducedPersonId: kai.id });
    const snaps = await contactSnapshots(await rows());
    expect(snaps.get(leo.id)).toMatchObject({ lastNonIntroContactAt: null });
    expect(snaps.get(leo.id)?.introsGiven.map((i) => [i.toName, i.metAt !== null])).toEqual([
      ["Kai", false],
      ["Dana", true],
    ]);
    const steps = await nextStepsFor(await rows(), all);
    expect(steps.get(leo.id)?.[0]).toMatchObject({ kind: "close_intro_loop", title: "Thank Leo and say how it went with Dana" });
    expect(steps.get(dana.id)?.map((s) => s.kind)).not.toContain("meet_intro");
    expect(steps.get(kai.id)?.[0]).toMatchObject({ kind: "meet_intro", title: "Follow up on Leo's intro" });
  });

  it("counts days in the owner's timezone", async () => {
    // 09:30 New York on Nov 27; the promise was due 22:00 New York on Nov 26, which is still Nov 27 in UTC.
    const nineThirty = new Date("2026-11-27T14:30:00Z");
    const due = new Date("2026-11-27T03:00:00Z");
    const sam = await createPerson({ fullName: "Sam Lee", roles: [], cadenceDays: 30 });
    await logInteraction({ personId: sam.id, type: "call", summary: "Call", occurredAt: due, notes: "", introducedPersonId: null, followUps: [{ description: "send the memo", dueAt: due }] });
    const top = async () => (await nextStepsFor(await listPeople({ sort: "name" }, nineThirty), all, nineThirty)).get(sam.id)?.[0];
    await updateSettings({ timezone: "America/New_York", defaultCadences: {} });
    expect(await top()).toMatchObject({ kind: "keep_promise", title: "Send the memo", score: 101, why: "You promised this; it was due yesterday." });
    await updateSettings({ timezone: "UTC", defaultCadences: {} });
    expect(await top()).toMatchObject({ kind: "keep_promise", score: 97, why: "You promised this; it's due today." });
  });

  it("an intro logged three calendar days after the first meeting (over 72 hours) still closes the loop", async () => {
    await updateSettings({ timezone: "UTC", defaultCadences: {} });
    const leo = await createPerson({ fullName: "Leo Park", roles: [], cadenceDays: 30 });
    const dana = await createPerson({ fullName: "Dana Lee", roles: [], cadenceDays: 30 });
    const intro = daysAgo(4);
    const met = new Date(Date.UTC(intro.getUTCFullYear(), intro.getUTCMonth(), intro.getUTCDate() - 3, 0, 30)); // 3 days earlier, just after midnight
    await log(dana.id, met);
    await log(leo.id, new Date(Date.UTC(intro.getUTCFullYear(), intro.getUTCMonth(), intro.getUTCDate(), 23, 0)), { type: "intro", summary: "Intro to Dana", introducedPersonId: dana.id });
    const steps = await nextStepsFor(await rows(), all);
    expect(steps.get(dana.id)?.map((s) => s.kind)).not.toContain("meet_intro");
    expect(steps.get(leo.id)?.[0]).toMatchObject({ kind: "close_intro_loop", title: "Thank Leo and say how it went with Dana" });
  });

  it("This week: everyone due or cold plus anyone with an urgent step, ranked by the step", async () => {
    const carla = await createPerson({ fullName: "Carla Cold", roles: [], cadenceDays: 21 });
    const dev = await createPerson({ fullName: "Dev Due", roles: [], cadenceDays: 21 });
    const ivy = await createPerson({ fullName: "Ivy Intro", roles: [], cadenceDays: 30 });
    const wes = await createPerson({ fullName: "Wes New", roles: [] }); // no cadence
    const pat = await createPerson({ fullName: "Pat Warm", roles: [], cadenceDays: 30 });
    await log(carla.id, daysAgo(40));
    await log(dev.id, daysAgo(25), { followUps: [{ description: "Send the memo", dueAt: daysAgo(2) }] });
    await log(ivy.id, daysAgo(2), { type: "intro", summary: "Intro to Wes", introducedPersonId: wes.id });
    await log(pat.id, daysAgo(5));

    const d = await getDashboard();
    expect(d.attention.map((p) => p.fullName)).toEqual(["Carla Cold", "Dev Due"]); // health order
    const { rows: week, steps, ...fold } = await thisWeek(d, all);
    expect(week.map((p) => p.fullName)).toEqual(["Dev Due", "Wes New", "Carla Cold"]);
    // No measured pace and few new people: nothing is folded (spec 0005, LS-10).
    expect(fold).toEqual({ later: [], laterLabel: null, note: null });
    expect(steps.get(dev.id)?.[0]).toMatchObject({ kind: "keep_promise" });
    expect(steps.get(wes.id)?.[0]).toMatchObject({ kind: "meet_intro", title: "Follow up on Ivy's intro" });
  });

  it("returns nothing for an empty list without querying", async () => {
    expect((await contactSnapshots([])).size).toBe(0);
  });
});
