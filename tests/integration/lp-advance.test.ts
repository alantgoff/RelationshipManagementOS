import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { people } from "@/db/schema";
import { advanceLpStage, createPerson, setLpStage } from "@/server/actions/people";
import { getPerson } from "@/server/queries/person";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

beforeEach(async () => {
  actAs("test-user");
  await resetDb();
});
afterAll(teardownDb);

/** Spec 0004: the next step's "Move to <stage>" is a conditional move, so a stale tap does nothing. */
describe("advanceLpStage", () => {
  it("moves the LP when their stage is still the one the page showed", async () => {
    const { id } = await createPerson({ fullName: "Nina LP", roles: ["prospective_lp"], lpStage: "first_meeting" });
    expect(await advanceLpStage(id, "first_meeting", "data_room")).toEqual({ moved: true, stage: "data_room" });
    expect((await getPerson(id))?.lpStage).toBe("data_room");
  });

  it("a stale tap changes nothing: a committed LP is not moved back to Data room", async () => {
    const { id } = await createPerson({ fullName: "Lee LP", roles: ["prospective_lp"], lpStage: "first_meeting" });
    await setLpStage(id, "committed"); // e.g. from another tab, after the page with the old step loaded
    expect(await advanceLpStage(id, "first_meeting", "data_room")).toEqual({ moved: false, stage: "committed" });
    const p = await getPerson(id);
    expect(p?.lpStage).toBe("committed");
    expect(p?.roles).toContain("committed_lp");
  });

  it("never moves anyone out of committed or passed, even when asked from that stage", async () => {
    const committed = await createPerson({ fullName: "Committed", roles: ["prospective_lp", "committed_lp"], lpStage: "committed" });
    const passed = await createPerson({ fullName: "Passed", roles: ["prospective_lp"], lpStage: "passed" });
    expect((await advanceLpStage(committed.id, "committed", "data_room")).moved).toBe(false);
    expect((await advanceLpStage(passed.id, "passed", "first_meeting")).moved).toBe(false);
    expect((await getPerson(committed.id))?.lpStage).toBe("committed");
    expect((await getPerson(passed.id))?.lpStage).toBe("passed");
  });

  it("does nothing for someone with no stage", async () => {
    const { id } = await createPerson({ fullName: "No stage", roles: ["prospective_lp"] });
    expect(await advanceLpStage(id, "identified", "intro_made")).toEqual({ moved: false, stage: null });
    expect((await getPerson(id))?.lpStage).toBeNull();
  });

  it("applies setLpStage's role rules: reaching committed adds committed_lp", async () => {
    const { id } = await createPerson({ fullName: "Sam Soft", roles: ["prospective_lp"], lpStage: "soft_commit" });
    expect((await advanceLpStage(id, "soft_commit", "committed")).moved).toBe(true);
    const p = await getPerson(id);
    expect(p?.lpStage).toBe("committed");
    expect(p?.roles).toEqual(expect.arrayContaining(["prospective_lp", "committed_lp"]));
  });

  it("spec 0005: a move restarts the stage clock, and a stale tap leaves it alone", async () => {
    const { id } = await createPerson({ fullName: "Nina LP", roles: ["prospective_lp"], lpStage: "first_meeting" });
    const aged = daysAgo(40);
    const age = () => getDb().update(people).set({ lpStageSince: aged }).where(eq(people.id, id));
    const clock = async () => (await getDb().select({ at: people.lpStageSince }).from(people).where(eq(people.id, id)))[0].at;

    await age();
    expect((await advanceLpStage(id, "first_meeting", "data_room")).moved).toBe(true);
    const moved = await clock();
    expect(moved).not.toBeNull();
    expect(Math.abs(Date.now() - moved!.getTime())).toBeLessThan(60_000);

    await age();
    expect(await advanceLpStage(id, "first_meeting", "data_room")).toEqual({ moved: false, stage: "data_room" });
    expect(await clock()).toEqual(aged);
  });

  it("is owner-scoped and validates its input", async () => {
    const { id } = await createPerson({ fullName: "Mine", roles: ["prospective_lp"], lpStage: "first_meeting" });
    actAs("other-user");
    await expect(advanceLpStage(id, "first_meeting", "data_room")).rejects.toThrow("Person not found");
    actAs("test-user");
    expect((await getPerson(id))?.lpStage).toBe("first_meeting");
    await expect(advanceLpStage("not-a-uuid", "first_meeting", "data_room")).rejects.toThrow();
    // @ts-expect-error: a stage the enum does not have
    await expect(advanceLpStage(id, "first_meeting", "closed")).rejects.toThrow();
    expect((await getPerson(id))?.lpStage).toBe("first_meeting");
  });
});
