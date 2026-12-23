import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { companies, people } from "@/db/schema";
import { TRACKING_DEFAULT_DAYS } from "@/domain/deal-steps";
import { DEAL_STAGES, type CompanyKind, type DealStage } from "@/domain/enums";
import { addDays } from "@/lib/time";
import {
  advanceDealStage,
  archiveCompany,
  clearDeal,
  createCompany,
  restoreCompany,
  setDealSource,
  setDealStage,
  updateCompany,
} from "@/server/actions/companies";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import type { CompanyInput } from "@/server/validation";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/** Spec 0007 section 2: the company form and the deal's stage rules. Who sent a deal: deal-source.test.ts. */

const OWNER = "test-user";
const OTHER = "other-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(teardownDb);

const row = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const startup = async (name = "Halcyon", extra: Partial<CompanyInput> = {}) => (await createCompany({ name, kind: "startup", ...extra })).id;
const AGED = daysAgo(40);
const age = (id: string) => getDb().update(companies).set({ dealStageSince: AGED }).where(eq(companies.id, id));
const isJustNow = (at: Date | null) => at !== null && Math.abs(Date.now() - at.getTime()) < 60_000;

describe("the company form", () => {
  it("creates a company with what was typed, blanks as nothing, and no deal", async () => {
    const paul = await createPerson({ fullName: "Paul Reyes", roles: ["deal_source"] });
    const { id } = await createCompany({
      name: "  Halcyon ",
      kind: "startup",
      domain: " halcyon.example ",
      sector: "Fintech",
      round: "seed",
      location: "",
      notes: "  Payments for clinics.  ",
      raisingUsd: 4_000_000,
      sourcePersonId: paul.id,
    });
    expect(await row(id)).toMatchObject({
      userId: OWNER,
      name: "Halcyon",
      kind: "startup",
      domain: "halcyon.example",
      sector: "Fintech",
      round: "seed",
      location: null,
      notes: "Payments for clinics.",
      raisingUsd: 4_000_000,
      sourcePersonId: paul.id,
      dealStage: null,
      dealStageSince: null,
      archivedAt: null,
    });
  });

  it("a company is other unless it says what it is", async () => {
    const { id } = await createCompany({ name: "Northwind" });
    expect((await row(id)).kind).toBe("other");
  });

  it("refuses a name the owner already has, in any case, and says when that one is archived", async () => {
    const id = await startup("Halcyon");
    await expect(createCompany({ name: "halcyon" })).rejects.toThrow("You already have a company called Halcyon.");
    await archiveCompany(id);
    await expect(createCompany({ name: "HALCYON " })).rejects.toThrow(
      "You already have a company called Halcyon. It is archived: restore it to use it again.",
    );
    expect(await getDb().select().from(companies)).toHaveLength(1);
  });

  it("refuses what is not a company: no name, an unknown kind or round, part dollars, a negative raise", async () => {
    await expect(createCompany({ name: "   " })).rejects.toThrow();
    await expect(createCompany({ name: "x".repeat(201) })).rejects.toThrow();
    // @ts-expect-error: not a kind
    await expect(createCompany({ name: "Halcyon", kind: "unicorn" })).rejects.toThrow();
    // @ts-expect-error: not a round
    await expect(createCompany({ name: "Halcyon", round: "series_z" })).rejects.toThrow();
    await expect(createCompany({ name: "Halcyon", raisingUsd: 1_000_000.5 })).rejects.toThrow();
    await expect(createCompany({ name: "Halcyon", raisingUsd: -1 })).rejects.toThrow();
    await expect(createCompany({ name: "Halcyon", sourcePersonId: "not-a-uuid" })).rejects.toThrow();
    expect(await getDb().select().from(companies)).toEqual([]);
  });

  it("saves edits, clears what is sent as nothing, and leaves alone what the form did not send", async () => {
    const paul = await createPerson({ fullName: "Paul Reyes" });
    const id = await startup("Halcyon", { sector: "Fintech", round: "seed", raisingUsd: 4_000_000, sourcePersonId: paul.id });
    await updateCompany(id, { name: "Halcyon", kind: "startup", sector: "", round: null, notes: "Met at the demo day." });
    expect(await row(id)).toMatchObject({ sector: null, round: null, notes: "Met at the demo day.", raisingUsd: 4_000_000, sourcePersonId: paul.id });

    await updateCompany(id, { name: "Halcyon", kind: "startup", raisingUsd: null, sourcePersonId: null });
    expect(await row(id)).toMatchObject({ raisingUsd: null, sourcePersonId: null, notes: "Met at the demo day." });
  });

  it("the form never touches the deal", async () => {
    const id = await startup();
    await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
    await age(id);
    await updateCompany(id, { name: "Halcyon Labs", kind: "startup", sector: "Fintech" });
    expect(await row(id)).toMatchObject({ name: "Halcyon Labs", dealStage: "tracking", dealStageSince: AGED, revisitOn: "2027-03-01" });
  });

  it("a company in the deal flow stays a startup or a portfolio company", async () => {
    const id = await startup();
    await setDealStage(id, "met");
    await expect(updateCompany(id, { name: "Halcyon", kind: "investor" })).rejects.toThrow(
      "Halcyon is in your deal flow, so it stays a startup or a portfolio company. Remove the deal first to change that.",
    );
    expect((await row(id)).kind).toBe("startup");

    await updateCompany(id, { name: "Halcyon", kind: "portfolio" });
    expect((await row(id)).kind).toBe("portfolio");
    await clearDeal(id);
    await updateCompany(id, { name: "Halcyon", kind: "investor" });
    expect((await row(id)).kind).toBe("investor");
  });

  it("archiving hides nothing but the company itself: the deal and the links stay, and restore brings it back", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const [{ id }] = await getDb().select().from(companies);
    await setDealStage(id, "diligence");
    await archiveCompany(id);
    expect((await row(id)).archivedAt).not.toBeNull();
    expect(await row(id)).toMatchObject({ dealStage: "diligence", kind: "startup" });
    const [linked] = await getDb().select().from(people).where(eq(people.id, priya.id));
    expect(linked).toMatchObject({ company: "Halcyon", companyId: id });

    await restoreCompany(id);
    expect((await row(id)).archivedAt).toBeNull();
  });
});

describe("VC-5: the stage rules", () => {
  it("a first stage starts the deal and its clock", async () => {
    const id = await startup();
    await setDealStage(id, "new");
    const c = await row(id);
    expect(c).toMatchObject({ dealStage: "new", kind: "startup", revisitOn: null, passReason: null });
    expect(isJustNow(c.dealStageSince)).toBe(true);
  });

  it("moving to Invested makes the company portfolio", async () => {
    const id = await startup();
    await setDealStage(id, "term_sheet");
    await setDealStage(id, "won");
    expect(await row(id)).toMatchObject({ dealStage: "won", kind: "portfolio" });
  });

  it.each<[CompanyKind, DealStage, CompanyKind]>([
    ["other", "new", "startup"],
    ["investor", "met", "startup"],
    ["lp", "tracking", "startup"],
    ["startup", "diligence", "startup"],
    ["portfolio", "met", "portfolio"],
    ["other", "won", "portfolio"],
  ])("a stage on a company that is %s, set to %s, leaves it %s", async (kind, stage, expected) => {
    const { id } = await createCompany({ name: "Halcyon", kind });
    await setDealStage(id, stage);
    expect((await row(id)).kind).toBe(expected);
  });

  describe("tracking", () => {
    it("without a date checks back 90 days from today, counted where the owner is", async () => {
      // 03:30 UTC on March 10 is still the evening of March 9 in Los Angeles.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-03-10T03:30:00Z"));
      await updateSettings({ timezone: "America/Los_Angeles", defaultCadences: {} });
      const id = await startup();
      await setDealStage(id, "tracking");
      expect(TRACKING_DEFAULT_DAYS).toBe(90);
      expect((await row(id)).revisitOn).toBe("2027-06-07");

      // The same moment is already March 10 in Tokyo.
      await updateSettings({ timezone: "Asia/Tokyo", defaultCadences: {} });
      const other = await startup("Northwind");
      await setDealStage(other, "tracking", { revisitOn: null });
      expect((await row(other)).revisitOn).toBe(addDays("2027-03-10", 90));
    });

    it("keeps the date it was given", async () => {
      const id = await startup();
      await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
      expect(await row(id)).toMatchObject({ dealStage: "tracking", revisitOn: "2027-03-01" });
    });

    it("saved again without a date keeps the day already planned; a new date replaces it", async () => {
      const id = await startup();
      await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
      await setDealStage(id, "tracking");
      expect((await row(id)).revisitOn).toBe("2027-03-01");
      await setDealStage(id, "tracking", { revisitOn: "2027-05-15" });
      expect((await row(id)).revisitOn).toBe("2027-05-15");
    });

    it("leaving tracking clears the date, and a date sent with any other stage is not kept", async () => {
      const id = await startup();
      await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
      await setDealStage(id, "met");
      expect(await row(id)).toMatchObject({ dealStage: "met", revisitOn: null });
      await setDealStage(id, "diligence", { revisitOn: "2027-03-01" });
      expect((await row(id)).revisitOn).toBeNull();
    });

    it("refuses a date that is not a real YYYY-MM-DD day, and changes nothing", async () => {
      const id = await startup();
      await setDealStage(id, "met");
      for (const bad of ["2027-02-30", "2027-13-01", "03/01/2027", "2027-3-1", "next March", ""]) {
        await expect(setDealStage(id, "tracking", { revisitOn: bad }), bad).rejects.toThrow();
      }
      expect(await row(id)).toMatchObject({ dealStage: "met", revisitOn: null });
    });
  });

  describe("the pass reason", () => {
    it("is kept on passed and lost, and cleared by any other stage", async () => {
      const id = await startup();
      await setDealStage(id, "passed", { passReason: "  Too early for us.  " });
      expect(await row(id)).toMatchObject({ dealStage: "passed", passReason: "Too early for us." });
      await setDealStage(id, "lost", { passReason: "Went with another fund." });
      expect(await row(id)).toMatchObject({ dealStage: "lost", passReason: "Went with another fund." });
      await setDealStage(id, "met");
      expect(await row(id)).toMatchObject({ dealStage: "met", passReason: null });
    });

    it("is not kept when sent with a stage that is not an ending", async () => {
      const id = await startup();
      await setDealStage(id, "diligence", { passReason: "Too early for us." });
      expect((await row(id)).passReason).toBeNull();
      await setDealStage(id, "tracking", { passReason: "Too early for us." });
      expect((await row(id)).passReason).toBeNull();
    });

    it("saved again without a reason keeps the one there; an empty one clears it", async () => {
      const id = await startup();
      await setDealStage(id, "passed", { passReason: "Too early for us." });
      await setDealStage(id, "passed");
      expect((await row(id)).passReason).toBe("Too early for us.");
      await setDealStage(id, "passed", { passReason: "   " });
      expect((await row(id)).passReason).toBeNull();
      await setDealStage(id, "passed", { passReason: "Market too small." });
      await setDealStage(id, "passed", { passReason: null });
      expect((await row(id)).passReason).toBeNull();
    });
  });

  describe("the stage clock", () => {
    it("restarts when the stage really changes", async () => {
      const id = await startup();
      await setDealStage(id, "new");
      await age(id);
      await setDealStage(id, "met");
      expect(isJustNow((await row(id)).dealStageSince)).toBe(true);
    });

    it("is left alone when the same stage is saved again, with or without a new date or reason", async () => {
      const id = await startup();
      await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
      await age(id);
      await setDealStage(id, "tracking");
      await setDealStage(id, "tracking", { revisitOn: "2027-05-15" });
      expect(await row(id)).toMatchObject({ dealStageSince: AGED, revisitOn: "2027-05-15" });

      await setDealStage(id, "passed", { passReason: "Too early for us." });
      await age(id);
      await setDealStage(id, "passed", { passReason: "Market too small." });
      expect(await row(id)).toMatchObject({ dealStageSince: AGED, passReason: "Market too small." });
    });
  });

  describe("the one-tap move", () => {
    it("moves the deal while its stage is still the one the page showed, by the same rules", async () => {
      const id = await startup();
      await setDealStage(id, "new");
      await age(id);
      expect(await advanceDealStage(id, "new", "met")).toEqual({ moved: true, stage: "met" });
      const met = await row(id);
      expect(met.dealStage).toBe("met");
      expect(isJustNow(met.dealStageSince)).toBe(true);

      await setDealStage(id, "term_sheet");
      expect(await advanceDealStage(id, "term_sheet", "won")).toEqual({ moved: true, stage: "won" });
      expect(await row(id)).toMatchObject({ dealStage: "won", kind: "portfolio" });
    });

    it("into tracking sets the default day; out of tracking clears it", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-03-10T12:00:00Z"));
      const id = await startup();
      await setDealStage(id, "met");
      expect((await advanceDealStage(id, "met", "tracking")).moved).toBe(true);
      expect((await row(id)).revisitOn).toBe("2027-06-08");
      expect(await advanceDealStage(id, "tracking", "met")).toEqual({ moved: true, stage: "met" });
      expect((await row(id)).revisitOn).toBeNull();
    });

    it("a stale tap changes nothing and reports where the deal is now", async () => {
      const id = await startup();
      await setDealStage(id, "new");
      await setDealStage(id, "diligence"); // e.g. from another tab, after the page with the old step loaded
      await age(id);
      expect(await advanceDealStage(id, "new", "met")).toEqual({ moved: false, stage: "diligence" });
      expect(await row(id)).toMatchObject({ dealStage: "diligence", dealStageSince: AGED, kind: "startup" });
    });

    it("of two taps on the same step, only one moves the deal", async () => {
      const id = await startup();
      await setDealStage(id, "new");
      const results = await Promise.all([advanceDealStage(id, "new", "met"), advanceDealStage(id, "new", "met")]);
      expect(results.map((r) => r.moved).sort()).toEqual([false, true]);
      expect(results.map((r) => r.stage)).toEqual(["met", "met"]);
    });

    it.each<DealStage>(["won", "passed", "lost"])("never moves a deal out of %s", async (settled) => {
      const id = await startup();
      await setDealStage(id, settled, { passReason: "Too early for us." });
      await age(id);
      const before = await row(id);
      expect(await advanceDealStage(id, settled, "met")).toEqual({ moved: false, stage: settled });
      expect(await advanceDealStage(id, "new", "met")).toEqual({ moved: false, stage: settled });
      expect(await row(id)).toMatchObject({ dealStage: settled, dealStageSince: AGED, kind: before.kind, passReason: before.passReason });
    });

    it("does nothing for a company with no deal, or when asked to move a stage to itself", async () => {
      const id = await startup();
      expect(await advanceDealStage(id, "new", "met")).toEqual({ moved: false, stage: null });
      expect((await row(id)).dealStage).toBeNull();

      await setDealStage(id, "met");
      await age(id);
      expect(await advanceDealStage(id, "met", "met")).toEqual({ moved: false, stage: "met" });
      expect((await row(id)).dealStageSince).toEqual(AGED);
    });

    it("validates its input", async () => {
      const id = await startup();
      await setDealStage(id, "new");
      await expect(advanceDealStage("not-a-uuid", "new", "met")).rejects.toThrow();
      // @ts-expect-error: a stage the enum does not have
      await expect(advanceDealStage(id, "new", "closed")).rejects.toThrow();
      // @ts-expect-error: a stage the enum does not have
      await expect(setDealStage(id, "closed")).rejects.toThrow();
      expect((await row(id)).dealStage).toBe("new");
    });
  });

  it("clearing the deal keeps the company, what it is, who sent it and what it is raising", async () => {
    const paul = await createPerson({ fullName: "Paul Reyes" });
    const id = await startup("Halcyon", { raisingUsd: 4_000_000, sourcePersonId: paul.id });
    await setDealStage(id, "passed", { passReason: "Too early for us." });
    await clearDeal(id);
    expect(await row(id)).toMatchObject({
      name: "Halcyon",
      kind: "startup",
      dealStage: null,
      dealStageSince: null,
      revisitOn: null,
      passReason: null,
      raisingUsd: 4_000_000,
      sourcePersonId: paul.id,
    });

    // A deal started again begins a new clock.
    await setDealStage(id, "new");
    expect(isJustNow((await row(id)).dealStageSince)).toBe(true);
  });
});

describe("VC-8: one owner can never read, link to or move another owner's company", () => {
  it("every company action on another owner's company is refused and changes nothing", async () => {
    const id = await startup("Halcyon", { sector: "Fintech" });
    await setDealStage(id, "tracking", { revisitOn: "2027-03-01" });
    await age(id);
    const before = await row(id);

    actAs(OTHER);
    const mine = await createPerson({ fullName: "Their Scout" });
    await expect(updateCompany(id, { name: "Hijacked", kind: "other" })).rejects.toThrow("Company not found");
    await expect(archiveCompany(id)).rejects.toThrow("Company not found");
    await expect(restoreCompany(id)).rejects.toThrow("Company not found");
    await expect(clearDeal(id)).rejects.toThrow("Company not found");
    await expect(setDealSource(id, mine.id)).rejects.toThrow("Company not found");
    await expect(setDealSource(id, null)).rejects.toThrow("Company not found");
    await expect(advanceDealStage(id, "tracking", "met")).rejects.toThrow("Company not found");
    await expect(advanceDealStage(id, "won", "met")).rejects.toThrow("Company not found");
    for (const stage of DEAL_STAGES) {
      await expect(setDealStage(id, stage, { revisitOn: "2028-01-01", passReason: "Not ours." }), stage).rejects.toThrow("Company not found");
    }
    actAs(OWNER);

    expect(await row(id)).toEqual(before);
  });

  it("another owner's person can never be named as who sent a deal", async () => {
    const paul = await createPerson({ fullName: "Paul Reyes" });
    actAs(OTHER);
    const theirs = await startup("Northwind");
    await expect(createCompany({ name: "Shell Co", kind: "startup", sourcePersonId: paul.id })).rejects.toThrow("Person not found");
    await expect(updateCompany(theirs, { name: "Northwind", kind: "startup", sourcePersonId: paul.id })).rejects.toThrow("Person not found");
    await expect(setDealSource(theirs, paul.id)).rejects.toThrow("Person not found");

    expect((await row(theirs)).sourcePersonId).toBeNull();
    expect((await getDb().select().from(companies).where(eq(companies.userId, OTHER))).map((c) => c.name)).toEqual(["Northwind"]);
  });

  it("two owners can each have a company of the same name, and each moves only their own", async () => {
    const mine = await startup("Halcyon");
    actAs(OTHER);
    const theirs = await startup("halcyon");
    await setDealStage(theirs, "won");
    actAs(OWNER);

    expect(await row(mine)).toMatchObject({ userId: OWNER, name: "Halcyon", kind: "startup", dealStage: null });
    expect(await row(theirs)).toMatchObject({ userId: OTHER, name: "halcyon", kind: "portfolio", dealStage: "won" });
  });
});
