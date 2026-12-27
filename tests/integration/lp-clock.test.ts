import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { people } from "@/db/schema";
import { createPerson, setLpStage, updatePerson } from "@/server/actions/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0005, section 5 and LS-8: `people.lp_stage_since` restarts only when the
 * stage really changes and is cleared with it. advanceLpStage, mergePeople and
 * the agent's undo are covered next to their own tests.
 */

beforeEach(async () => {
  actAs("test-user");
  await resetDb();
});
afterAll(teardownDb);

const row = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];

/** Pretend the stage was set 40 days ago, so a write that restarts the clock shows. */
async function age(id: string): Promise<Date> {
  const since = daysAgo(40);
  await getDb().update(people).set({ lpStageSince: since }).where(eq(people.id, id));
  return since;
}

/** Stamped by the write under test (the database's clock), not left over from `age`. */
function expectJustNow(at: Date | null) {
  expect(at).not.toBeNull();
  expect(Math.abs(Date.now() - at!.getTime())).toBeLessThan(60_000);
}

const lp = (lpStage: "identified" | "first_meeting" | "soft_commit" = "first_meeting") =>
  createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], lpStage });

describe("createPerson", () => {
  it("starts the clock for someone created with a stage", async () => {
    const { id } = await lp();
    expectJustNow((await row(id)).lpStageSince);
  });

  it("leaves the clock empty for someone created without one", async () => {
    const { id } = await createPerson({ fullName: "No Stage", roles: ["prospective_lp"] });
    expect(await row(id)).toMatchObject({ lpStage: null, lpStageSince: null });
  });
});

describe("setLpStage", () => {
  it("starts the clock when a first stage is set", async () => {
    const { id } = await createPerson({ fullName: "No Stage", roles: ["friend"] });
    await setLpStage(id, "identified");
    expectJustNow((await row(id)).lpStageSince);
  });

  it("keeps the clock when the same stage is set again", async () => {
    const { id } = await lp();
    const since = await age(id);
    await setLpStage(id, "first_meeting");
    expect(await row(id)).toMatchObject({ lpStage: "first_meeting", lpStageSince: since });
  });

  it("keeps the clock on a commitment-only edit", async () => {
    const { id } = await lp("soft_commit");
    const since = await age(id);
    await setLpStage(id, "soft_commit", 250_000);
    expect(await row(id)).toMatchObject({ lpStage: "soft_commit", lpCommitmentUsd: 250_000, lpStageSince: since });
  });

  it("restarts the clock when the stage changes", async () => {
    const { id } = await lp();
    await age(id);
    await setLpStage(id, "data_room");
    const p = await row(id);
    expect(p.lpStage).toBe("data_room");
    expectJustNow(p.lpStageSince);
  });

  it("clears the clock with the stage", async () => {
    const { id } = await lp();
    await age(id);
    await setLpStage(id, null);
    expect(await row(id)).toMatchObject({ lpStage: null, lpStageSince: null });
  });
});

describe("updatePerson", () => {
  const form = { fullName: "Priya Patel", roles: ["prospective_lp" as const] };

  it("keeps the clock when the form is saved again with the same stage", async () => {
    const { id } = await lp();
    const since = await age(id);
    await updatePerson(id, { ...form, company: "Halcyon", lpStage: "first_meeting" });
    expect(await row(id)).toMatchObject({ company: "Halcyon", lpStage: "first_meeting", lpStageSince: since });
  });

  it("restarts the clock when the form changes the stage", async () => {
    const { id } = await lp();
    await age(id);
    await updatePerson(id, { ...form, lpStage: "data_room" });
    const p = await row(id);
    expect(p.lpStage).toBe("data_room");
    expectJustNow(p.lpStageSince);
  });

  it("starts the clock when the form sets a first stage", async () => {
    const { id } = await createPerson(form);
    await updatePerson(id, { ...form, lpStage: "identified" });
    expectJustNow((await row(id)).lpStageSince);
  });

  it("clears the clock when the form clears the stage", async () => {
    const { id } = await lp();
    await age(id);
    await updatePerson(id, { ...form, lpStage: null });
    expect(await row(id)).toMatchObject({ lpStage: null, lpStageSince: null });
  });

  it("leaves the stage and its clock alone when the form carries no stage field", async () => {
    const { id } = await lp();
    const since = await age(id);
    await updatePerson(id, { ...form, company: "Halcyon" });
    expect(await row(id)).toMatchObject({ company: "Halcyon", lpStage: "first_meeting", lpStageSince: since });
  });
});

describe("migration 0006", () => {
  it("backfills the clock from updated_at where a stage exists, and nowhere else", async () => {
    const staged = await lp();
    const plain = await createPerson({ fullName: "No Stage", roles: ["friend"] });
    // As the rows stood before the column existed: no clock, last edited a while ago.
    const edited = daysAgo(12);
    await getDb().update(people).set({ lpStageSince: null, updatedAt: edited });

    const statements = readFileSync(fileURLToPath(new URL("../../src/db/migrations/0006_lp_stage_clock.sql", import.meta.url)), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s && !/^ALTER TABLE/i.test(s));
    expect(statements).toHaveLength(1);
    await getDb().execute(sql.raw(statements[0]));

    expect(await row(staged.id)).toMatchObject({ lpStageSince: edited, updatedAt: edited });
    expect(await row(plain.id)).toMatchObject({ lpStageSince: null, updatedAt: edited });
  });
});
