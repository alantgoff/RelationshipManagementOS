import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { undoLastTurn } from "@/agent/undo";
import { getDb } from "@/db/client";
import { agentTurns, people } from "@/db/schema";
import type { ImportedPerson } from "@/domain/csv";
import { setCadence } from "@/server/actions/cadence";
import { updateCompany } from "@/server/actions/companies";
import { importPeople } from "@/server/actions/import";
import { logInteraction } from "@/server/actions/interactions";
import {
  advanceLpStage,
  archivePerson,
  createPerson,
  mergePeople,
  restorePerson,
  setDealSourceQuality,
  setLpStage,
  updatePerson,
} from "@/server/actions/people";
import { runAsOwner } from "@/server/auth";
import type { PersonInput } from "@/server/validation";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0005 section 5: `people.cadence_set_at` moves only when `cadence_days`
 * really changes, so what the log has taught is held back by a change of
 * schedule and by nothing else. Every writer is tried both ways.
 */

const OWNER = "test-user";
const AGED = daysAgo(40);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const row = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];
const age = (id: string) => getDb().update(people).set({ cadenceSetAt: AGED }).where(eq(people.id, id));
const isJustNow = (at: Date | null) => at !== null && Math.abs(Date.now() - at.getTime()) < 60_000;

/** Someone whose schedule (every 30 days unless given) was set 40 days ago, so a write that moves the clock shows. */
async function person(input: Partial<PersonInput> = {}): Promise<string> {
  const { id } = await createPerson({ fullName: "Priya Shah", cadenceDays: 30, ...input });
  await age(id);
  return id;
}

/** The clock was left where it was. */
async function expectUntouched(id: string, cadenceDays: number | null = 30) {
  expect(await row(id)).toMatchObject({ cadenceDays, cadenceSetAt: AGED });
}

/** The schedule changed to `cadenceDays` and the clock restarted. */
async function expectRestarted(id: string, cadenceDays: number | null) {
  const p = await row(id);
  expect(p.cadenceDays).toBe(cadenceDays);
  expect(isJustNow(p.cadenceSetAt), String(p.cadenceSetAt)).toBe(true);
}

describe("createPerson", () => {
  it("starts the clock, with a schedule or without one", async () => {
    const chosen = await createPerson({ fullName: "Priya Shah", cadenceDays: 30 });
    const fromRole = await createPerson({ fullName: "Leo Park", roles: ["co_investor"] });
    const none = await createPerson({ fullName: "Ines Duarte" });
    await expectRestarted(chosen.id, 30);
    await expectRestarted(fromRole.id, 60);
    await expectRestarted(none.id, null);
  });
});

describe("updatePerson", () => {
  it("restarts the clock when the schedule changes", async () => {
    const id = await person();
    await updatePerson(id, { fullName: "Priya Shah", cadenceDays: 45 });
    await expectRestarted(id, 45);
  });

  it("restarts it when a first schedule is set, and when the schedule is taken away", async () => {
    const unset = await person({ cadenceDays: null });
    await expectUntouched(unset, null);
    await updatePerson(unset, { fullName: "Priya Shah", cadenceDays: 30 });
    await expectRestarted(unset, 30);

    await age(unset);
    await updatePerson(unset, { fullName: "Priya Shah", cadenceDays: null });
    await expectRestarted(unset, null);
  });

  it("leaves it alone when the same schedule is saved with a name fix, an email, a tag, a role, a stage or a company", async () => {
    const id = await person();
    await updatePerson(id, { fullName: "Priya Shah", cadenceDays: 30 });
    await updatePerson(id, {
      fullName: "Priya S. Shah",
      email: "priya@halcyon.example",
      company: "Halcyon",
      title: "CEO",
      notes: "Met at the demo day.",
      roles: ["founder", "prospective_lp"],
      tags: ["fintech"],
      lpStage: "first_meeting",
      dealSourceQuality: "high",
      cadenceDays: 30,
    });
    await expectUntouched(id);
    expect(await row(id)).toMatchObject({ fullName: "Priya S. Shah", company: "Halcyon", lpStage: "first_meeting" });
  });

  it("a schedule that follows the roles moves the clock only when the roles change it", async () => {
    // No schedule of their own: a founder's default is every 45 days.
    const id = await person({ cadenceDays: null, roles: ["founder"] });
    await expectUntouched(id, 45);

    // An operator's default is longer, so the founder's still decides.
    await updatePerson(id, { fullName: "Priya Shah", roles: ["founder", "operator"] });
    await expectUntouched(id, 45);

    await updatePerson(id, { fullName: "Priya Shah", roles: ["founder", "deal_source"] });
    await expectRestarted(id, 30);
  });

  it("an edit that is refused moves nothing", async () => {
    const id = await person();
    actAs("other-user");
    await expect(updatePerson(id, { fullName: "Hijack", cadenceDays: 7 })).rejects.toThrow("Person not found");
    actAs(OWNER);
    await expectUntouched(id);
  });
});

describe("setCadence", () => {
  it("restarts the clock when it changes the schedule, or sets a first one", async () => {
    const id = await person();
    expect((await setCadence(id, 30, 45)).changed).toBe(true);
    await expectRestarted(id, 45);

    const unset = await person({ fullName: "Leo Park", cadenceDays: null });
    expect((await setCadence(unset, null, 45)).changed).toBe(true);
    await expectRestarted(unset, 45);
  });

  it("leaves it alone on a stale tap, and when the schedule is already the one asked for", async () => {
    const id = await person();
    expect((await setCadence(id, 21, 45)).changed).toBe(false);
    expect((await setCadence(id, null, 45)).changed).toBe(false);
    expect((await setCadence(id, 30, 30)).changed).toBe(false);
    await expectUntouched(id);
  });
});

describe("CSV import, merging a row into someone already there", () => {
  const merge = (existingId: string, extra: Partial<ImportedPerson> = {}) =>
    importPeople({ people: [{ fullName: "Priya Shah", roles: [], tags: [], ...extra }], decisions: { 0: { action: "merge", existingId } } });

  it("keeps a schedule that is already set, and its clock, whatever the file says", async () => {
    const id = await person();
    await merge(id, { cadenceDays: 14, roles: ["prospective_lp"], company: "Halcyon", title: "CEO", tags: ["fintech"] });
    await expectUntouched(id);
    expect(await row(id)).toMatchObject({ company: "Halcyon", title: "CEO", roles: ["prospective_lp"] });
  });

  it("restarts the clock when it fills an empty schedule from the file", async () => {
    const id = await person({ cadenceDays: null });
    await merge(id, { cadenceDays: 14 });
    await expectRestarted(id, 14);
  });

  it("restarts it when a role from the file brings a schedule with it", async () => {
    const id = await person({ cadenceDays: null });
    await merge(id, { roles: ["co_investor"] });
    await expectRestarted(id, 60);
  });

  it("leaves it alone when there is still no schedule afterwards", async () => {
    const id = await person({ cadenceDays: null });
    await merge(id, { title: "CEO" });
    await expectUntouched(id, null);
  });
});

describe("the assistant's edits and their undo", () => {
  let n = 0;
  /** Run one tool call as the assistant, in a turn of its own. */
  async function tool(name: string, args: Record<string, unknown>) {
    const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER, steps: 1 }).returning({ id: agentTurns.id });
    const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: new Date(), tz: "UTC" };
    const out = await runAsOwner(OWNER, "eval", () =>
      executeToolCall({ id: `cadence_${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx),
    );
    expect(out.ok, out.text).toBe(true);
  }
  const undo = () => runAsOwner(OWNER, "eval", () => undoLastTurn(OWNER));

  it("a schedule the assistant changed restarts the clock, and so does putting it back", async () => {
    const id = await person();
    await tool("update_person", { person_id: shortId(id), cadence_days: 60 });
    await expectRestarted(id, 60);

    await age(id);
    expect(await undo()).toBe("Undid: Updated Priya Shah (cadence_days).");
    await expectRestarted(id, 30);
  });

  it("a fact texted about someone leaves the clock alone, and so does undoing it", async () => {
    const id = await person({ company: "Halcyon" });
    await tool("update_person", { person_id: shortId(id), company: "Northwind", company_change: "move", location: "Chicago", add_tags: ["fintech"] });
    await expectUntouched(id);
    expect(await row(id)).toMatchObject({ company: "Northwind", location: "Chicago" });

    expect(await undo()).toBe("Undid: Updated Priya Shah (company, location, add_tags).");
    await expectUntouched(id);
    expect(await row(id)).toMatchObject({ company: "Halcyon", location: null });
  });

  it("an LP stage set by text, and its undo, leave the clock alone", async () => {
    const id = await person();
    await tool("set_lp_stage", { person_id: shortId(id), stage: "first_meeting" });
    await expectUntouched(id);
    await undo();
    await expectUntouched(id);
    expect((await row(id)).lpStage).toBeNull();
  });

  it("someone the assistant added and then, on undo, archived keeps the clock of the day they were added", async () => {
    await tool("create_person", { full_name: "Marc Olsen", roles: ["founder"] });
    const [marc] = await getDb().select().from(people);
    await age(marc.id);
    await logInteraction({ personId: marc.id, type: "call", summary: "First call" });
    await undo();
    const after = await row(marc.id);
    expect(after.archivedAt).not.toBeNull();
    expect(after.cadenceSetAt).toEqual(AGED);
  });
});

describe("no other write touches it", () => {
  it("archive and restore, a source rating, an LP stage and a logged conversation leave the clock alone", async () => {
    const id = await person({ roles: ["prospective_lp"], lpStage: "identified" });
    await archivePerson(id);
    await restorePerson(id);
    await setDealSourceQuality(id, "high");
    await setLpStage(id, "intro_made", 250_000);
    expect((await advanceLpStage(id, "intro_made", "first_meeting")).moved).toBe(true);
    await setLpStage(id, null);
    await logInteraction({ personId: id, type: "meeting", summary: "Coffee" });
    await expectUntouched(id);
  });

  it("renaming their company leaves it alone", async () => {
    const id = await person({ company: "Halcyon" });
    await updateCompany((await row(id)).companyId!, { name: "Halcyon Labs", kind: "startup" });
    await expectUntouched(id);
    expect((await row(id)).company).toBe("Halcyon Labs");
  });

  it("merging a duplicate in leaves it alone while the schedule stays the same", async () => {
    const id = await person();
    const longer = await createPerson({ fullName: "Priya S.", cadenceDays: 90, company: "Halcyon" });
    const none = await createPerson({ fullName: "P. Shah", cadenceDays: null });
    await mergePeople(id, longer.id);
    await mergePeople(id, none.id);
    await expectUntouched(id);
    expect((await row(id)).company).toBe("Halcyon");
  });

  it("merging a duplicate in restarts it when the merge changes the schedule", async () => {
    const id = await person();
    const shorter = await createPerson({ fullName: "Priya S.", cadenceDays: 14 });
    await mergePeople(id, shorter.id);
    await expectRestarted(id, 14);

    const unset = await person({ fullName: "Leo Park", cadenceDays: null });
    const scheduled = await createPerson({ fullName: "Leo P.", cadenceDays: 60 });
    await mergePeople(unset, scheduled.id);
    await expectRestarted(unset, 60);
  });
});
