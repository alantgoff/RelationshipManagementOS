import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { pendingActions } from "@/db/schema";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { encrypt } from "@/lib/crypto";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson, setLpStage } from "@/server/actions/people";
import { createReminder, snoozeReminder } from "@/server/actions/reminders";
import { contactSnapshots, nextStepsFor } from "@/server/queries/next-steps";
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
    const d = snaps.get(dana.id)!;
    expect(d.introducedBy).toEqual({ name: "Leo", at: expect.any(Date) });
    expect(d.pendingDrafts).toBe(1);
    // A snoozed reminder counts from the end of the snooze.
    expect(d.openReminders[0].dueAt.getTime()).toBeGreaterThan(daysFromNow(6).getTime());

    const steps = await nextStepsFor(await rows(), all);
    expect(steps.get(leo.id)?.[0]).toMatchObject({ kind: "keep_promise", title: "Send Leo the memo" });
    expect(steps.get(dana.id)?.map((s) => s.kind).slice(0, 2)).toEqual(["send_draft", "meet_intro"]);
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

  it("returns nothing for an empty list without querying", async () => {
    expect((await contactSnapshots([])).size).toBe(0);
  });
});
