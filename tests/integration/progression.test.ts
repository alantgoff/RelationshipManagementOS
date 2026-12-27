import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, userSettings } from "@/db/schema";
import { MAX_LEVEL } from "@/domain/progression";
import { logInteraction, setFollowUpDone } from "@/server/actions/interactions";
import { archivePerson, createPerson, setLpStage } from "@/server/actions/people";
import { acknowledgeLevel, setShowAllFeatures, unlockNextLevel } from "@/server/actions/progress";
import { createReminder } from "@/server/actions/reminders";
import { getPerson } from "@/server/queries/person";
import { getProgress, progressCardProps, progressStats } from "@/server/queries/progress";
import { actAs, daysAgo, daysFromNow, resetDb, teardownDb } from "./helpers";

const OWNER = "ramp-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

/** A startup with a deal at New, as the company form would save it. */
const DEAL = { kind: "startup" as const, dealStage: "new" as const, dealStageSince: new Date() };

async function meet(personId: string, summary = "Coffee") {
  return logInteraction({ personId, type: "meeting", summary, occurredAt: daysAgo(1), notes: "", introducedPersonId: null, followUps: [] });
}

describe("guided ramp (spec 0003)", () => {
  it("a new owner starts at level 1 with only the basics", async () => {
    const p = await getProgress();
    expect(p).toMatchObject({ level: 1, showAll: false, justUnlocked: null });
    expect(Object.values(p.features).every((on) => !on)).toBe(true);
    expect(p.next?.level.number).toBe(2);
    expect(p.next?.ready).toBe(false);
  });

  it("counts the owner's own data, ignoring archived people and other owners", async () => {
    const a = await createPerson({ fullName: "Ana", cadenceDays: 30, roles: ["friend"] });
    const b = await createPerson({ fullName: "Ben", roles: [] });
    const gone = await createPerson({ fullName: "Gone", cadenceDays: 7, roles: ["founder"] });
    await archivePerson(gone.id);
    const i = await logInteraction({
      personId: a.id,
      type: "meeting",
      summary: "Lunch",
      occurredAt: daysAgo(2),
      notes: "",
      introducedPersonId: b.id,
      followUps: [{ description: "Send the deck", dueAt: daysFromNow(3) }],
    });
    await createReminder({ personId: b.id, reason: "Birthday", dueAt: daysFromNow(10) });
    const [fu] = (await getDb().query.followUps.findMany({ where: (t, { eq: e }) => e(t.interactionId, i.id) })) as { id: string }[];
    await setFollowUpDone(fu.id, true);
    await setLpStage(b.id, "identified");

    actAs("someone-else");
    await createPerson({ fullName: "Not mine", cadenceDays: 7, roles: ["friend"] });
    actAs(OWNER);

    expect(await progressStats(OWNER)).toEqual({
      people: 2,
      peopleWithCadence: 1,
      peopleContacted: 1,
      interactions: 1,
      activeDays: 1,
      promises: 2,
      promisesKept: 1,
      peopleWithRoles: 2, // setting Ben's LP stage made him a prospective LP
      peopleWithDetails: 0,
      fundSignals: 1,
      deals: 0,
    });
  });

  it("unlocks one level per press, only when ready, shows what's new once, and never goes back", async () => {
    await expect(unlockNextLevel()).rejects.toThrow(/finish the goals/);
    const people = await Promise.all(["Ana", "Ben", "Cy"].map((n) => createPerson({ fullName: n, cadenceDays: 30, roles: [] })));
    for (const p of people) await meet(p.id);

    let p = await getProgress();
    expect(p.next).toMatchObject({ ready: true, level: { number: 2, name: "Keep your word" } });
    expect(await unlockNextLevel()).toBe(2);
    p = await getProgress();
    expect(p).toMatchObject({ level: 2, justUnlocked: { number: 2, name: "Keep your word" } });
    expect(progressCardProps(p)?.recap).toBe("So far: 3 people · 3 conversations · 1 day in touch");
    expect(p.features).toMatchObject({ followUps: true, reminders: true, roles: false });
    // Not ready for level 3 yet: one press can't skip ahead.
    await expect(unlockNextLevel()).rejects.toThrow(/finish the goals/);

    await acknowledgeLevel();
    p = await getProgress();
    expect(p.justUnlocked).toBeNull();
    expect(p.next?.level.number).toBe(3);

    // Archiving everyone doesn't take level 2 away.
    for (const person of people) await archivePerson(person.id);
    expect((await getProgress()).level).toBe(2);
  });

  it("'show everything' turns every feature on and hides the ramp, and can be turned off again", async () => {
    await setShowAllFeatures(true);
    let p = await getProgress();
    expect(p).toMatchObject({ level: 1, showAll: true, next: null, justUnlocked: null });
    expect(Object.values(p.features).every(Boolean)).toBe(true);
    await setShowAllFeatures(false);
    p = await getProgress();
    expect(p.showAll).toBe(false);
    expect(p.features.roles).toBe(false);
  });

  it("counts distinct days in the owner's timezone, details beyond name, company and cadence, and a connected phone", async () => {
    await getDb().insert(userSettings).values({ userId: OWNER, timezone: "America/New_York" });
    const a = await createPerson({ fullName: "Ana", cadenceDays: 30, roles: [], title: "Partner" });
    const b = await createPerson({ fullName: "Ben", cadenceDays: 30, roles: [], tags: ["climate"] });
    // A company is asked for from level 1, so by itself it is not a detail (spec 0007).
    await createPerson({ fullName: "Cy", cadenceDays: 30, roles: [], company: "Halcyon" });
    // 02:00 UTC is still the previous evening in New York: same local day as 23:00 the day before.
    await logInteraction({ personId: a.id, type: "call", summary: "a", occurredAt: new Date("2026-09-10T02:00:00Z"), notes: "", introducedPersonId: null, followUps: [] });
    await logInteraction({ personId: b.id, type: "call", summary: "b", occurredAt: new Date("2026-09-09T23:00:00Z"), notes: "", introducedPersonId: null, followUps: [] });
    await logInteraction({ personId: b.id, type: "call", summary: "c", occurredAt: new Date("2026-09-12T15:00:00Z"), notes: "", introducedPersonId: null, followUps: [] });
    expect(await progressStats(OWNER)).toMatchObject({ activeDays: 2, peopleContacted: 2, peopleWithDetails: 2 });
    expect((await getProgress()).phoneConnected).toBe(false);
  });

  it("VC-9: at level 1 a company typed on a person is saved and shown, with no deal-flow tools and no detail counted", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", cadenceDays: 30, roles: [], company: "Halcyon" });
    const p = await getProgress();
    expect(p.level).toBe(1);
    expect(p.features).toMatchObject({ dealFlow: false, details: false });
    expect((await getPerson(id))?.company).toBe("Halcyon");
    expect(await progressStats(OWNER)).toMatchObject({ people: 1, peopleWithDetails: 0, deals: 0 });
  });

  it("counts the owner's companies that carry a deal, not archived ones, plain companies or another owner's", async () => {
    await getDb()
      .insert(companies)
      .values([
        { userId: OWNER, name: "Halcyon", ...DEAL },
        { userId: OWNER, name: "Tessel", ...DEAL, dealStage: "passed" as const },
        { userId: OWNER, name: "Gone Co", ...DEAL, archivedAt: new Date() },
        { userId: OWNER, name: "Northgate Capital", kind: "investor" as const },
        { userId: "someone-else", name: "Not mine", ...DEAL },
      ]);
    expect((await progressStats(OWNER)).deals).toBe(2);
  });

  it("level 4 waits for a company in the deal flow, which level 3's tools can add", async () => {
    await getDb().insert(userSettings).values({ userId: OWNER, level: 3, levelSeen: 3 });
    const people = await Promise.all(
      Array.from({ length: 8 }, (_, i) => createPerson({ fullName: `Person ${i}`, cadenceDays: 30, roles: i < 3 ? ["founder"] : [] })),
    );
    for (const [i, person] of people.slice(0, 3).entries()) {
      await logInteraction({ personId: person.id, type: "call", summary: "Call", occurredAt: daysAgo(i + 1), notes: "", introducedPersonId: null, followUps: [] });
    }
    const p = await getProgress();
    expect(p.features.dealFlow).toBe(true);
    expect(p.next!.goals.filter((g) => !g.done)).toEqual([{ label: "Add a company to your deal flow", current: 0, target: 1, done: false, href: "/companies/new" }]);
    await expect(unlockNextLevel()).rejects.toThrow(/finish the goals/);

    await getDb().insert(companies).values({ userId: OWNER, name: "Halcyon", ...DEAL });
    expect(await unlockNextLevel()).toBe(4);
  });

  it("an out-of-range stored level is clamped, and the top level has no next goal", async () => {
    await getDb().insert(userSettings).values({ userId: OWNER, level: 99, levelSeen: 99 });
    const p = await getProgress();
    expect(p).toMatchObject({ level: MAX_LEVEL, next: null, justUnlocked: null });
    expect(await unlockNextLevel()).toBe(MAX_LEVEL);
    const [row] = await getDb().select().from(userSettings).where(eq(userSettings.userId, OWNER));
    expect(row.level).toBe(99);
  });
});
