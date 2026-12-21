import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { people } from "@/db/schema";
import { setCadence } from "@/server/actions/cadence";
import { createPerson } from "@/server/actions/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

beforeEach(async () => {
  actAs("test-user");
  await resetDb();
});
afterAll(teardownDb);

const row = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];

/** Someone last edited ten days ago, so a write that bumps updated_at shows. */
async function person(cadenceDays: number | null): Promise<{ id: string; edited: Date }> {
  const { id } = await createPerson({ fullName: "Sam Rivera", cadenceDays });
  const edited = daysAgo(10);
  await getDb().update(people).set({ updatedAt: edited }).where(eq(people.id, id));
  return { id, edited };
}

/** Spec 0005: "Use every 6 weeks" is a conditional write, so a stale tap does nothing. */
describe("setCadence", () => {
  it("sets a first schedule when none is stored, and counts as an edit", async () => {
    const { id, edited } = await person(null);
    expect(await setCadence(id, null, 45)).toEqual({ changed: true, cadenceDays: 45 });
    const p = await row(id);
    expect(p.cadenceDays).toBe(45);
    expect(p.updatedAt.getTime()).toBeGreaterThan(edited.getTime());
    expect(Date.now() - p.updatedAt.getTime()).toBeLessThan(60_000);
  });

  it("changes the schedule while it is still the one the page showed", async () => {
    const { id, edited } = await person(30);
    expect(await setCadence(id, 30, 45)).toEqual({ changed: true, cadenceDays: 45 });
    const p = await row(id);
    expect(p.cadenceDays).toBe(45);
    expect(p.updatedAt.getTime()).toBeGreaterThan(edited.getTime());
  });

  it("a stale tap changes nothing and reports the schedule stored now", async () => {
    const set = await person(30);
    expect(await setCadence(set.id, 21, 45)).toEqual({ changed: false, cadenceDays: 30 });
    expect(await setCadence(set.id, null, 45)).toEqual({ changed: false, cadenceDays: 30 });
    expect(await row(set.id)).toMatchObject({ cadenceDays: 30, updatedAt: set.edited });

    const unset = await person(null);
    expect(await setCadence(unset.id, 30, 45)).toEqual({ changed: false, cadenceDays: null });
    expect(await row(unset.id)).toMatchObject({ cadenceDays: null, updatedAt: unset.edited });
  });

  it("does not count as an edit when the schedule is already the one asked for", async () => {
    const { id, edited } = await person(30);
    expect(await setCadence(id, 30, 30)).toEqual({ changed: false, cadenceDays: 30 });
    expect((await row(id)).updatedAt).toEqual(edited);
  });

  it("accepts 1 to 3650 days and rejects anything else", async () => {
    const { id, edited } = await person(null);
    for (const bad of [0, 3651, -7, 1.5, Number.NaN]) {
      await expect(setCadence(id, null, bad)).rejects.toThrow();
    }
    // @ts-expect-error: a form string is not a number of days
    await expect(setCadence(id, null, "45")).rejects.toThrow();
    expect(await row(id)).toMatchObject({ cadenceDays: null, updatedAt: edited });

    expect(await setCadence(id, null, 1)).toEqual({ changed: true, cadenceDays: 1 });
    expect(await setCadence(id, 1, 3650)).toEqual({ changed: true, cadenceDays: 3650 });
  });

  it("is owner-scoped and validates the id", async () => {
    const { id, edited } = await person(30);
    actAs("other-user");
    await expect(setCadence(id, 30, 45)).rejects.toThrow("Person not found");
    actAs("test-user");
    expect(await row(id)).toMatchObject({ cadenceDays: 30, updatedAt: edited });
    await expect(setCadence("not-a-uuid", 30, 45)).rejects.toThrow();
  });
});
