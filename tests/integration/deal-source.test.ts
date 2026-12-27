import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, people } from "@/db/schema";
import type { CompanyKind } from "@/domain/enums";
import { createCompany, setDealSource, setDealStage, updateCompany } from "@/server/actions/companies";
import { logInteraction, updateInteraction } from "@/server/actions/interactions";
import { createPerson } from "@/server/actions/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/** Spec 0007 section 2, "Who sent it": set by hand, or by logging the intro that brought the deal. */

const OWNER = "test-user";
const OTHER = "other-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const row = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const AGED = daysAgo(40);
const age = (id: string) => getDb().update(companies).set({ dealStageSince: AGED }).where(eq(companies.id, id));
const isJustNow = (at: Date | null) => at !== null && Math.abs(Date.now() - at.getTime()) < 60_000;

describe("who sent the deal, set by hand", () => {
  it("can be set, changed and cleared", async () => {
    const paul = await createPerson({ fullName: "Paul Reyes" });
    const ana = await createPerson({ fullName: "Ana Lima" });
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealSource(id, paul.id);
    expect((await row(id)).sourcePersonId).toBe(paul.id);
    await setDealSource(id, ana.id);
    expect((await row(id)).sourcePersonId).toBe(ana.id);
    await setDealSource(id, null);
    expect((await row(id)).sourcePersonId).toBeNull();
    await expect(setDealSource(id, "not-a-uuid")).rejects.toThrow();
  });
});

describe("VC-12: an intro to someone at a startup says who sent the deal", () => {
  /** An introducer, and a founder whose company was linked from their record. */
  async function scene(founderRoles: ("founder" | "operator" | "prospective_lp")[] = ["founder"]) {
    const paul = await createPerson({ fullName: "Paul Reyes", roles: ["deal_source"] });
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: founderRoles });
    const [{ companyId }] = await getDb().select().from(people).where(eq(people.id, priya.id));
    return { paul, priya, companyId: companyId! };
  }
  const intro = (from: string, to: string | null) => logInteraction({ personId: from, type: "intro", summary: "Intro", introducedPersonId: to });

  it("names the introducer and puts the company in the deal flow at New, its clock starting when the intro was made", async () => {
    const { paul, priya, companyId } = await scene();
    expect(await row(companyId)).toMatchObject({ kind: "startup", sourcePersonId: null, dealStage: null });

    // The intro happened a week ago and is logged today: the deal has been waiting a week.
    const madeOn = daysAgo(7);
    await logInteraction({ personId: paul.id, type: "intro", summary: "Intro to Priya", introducedPersonId: priya.id, occurredAt: madeOn });

    const c = await row(companyId);
    expect(c).toMatchObject({ sourcePersonId: paul.id, dealStage: "new", kind: "startup" });
    expect(c.dealStageSince?.getTime()).toBe(madeOn.getTime());
  });

  it("an intro logged as it happens starts the clock now", async () => {
    const { paul, priya, companyId } = await scene();
    const { sourced } = await intro(paul.id, priya.id);
    expect(sourced).toEqual({ companyId, companyName: (await row(companyId)).name, startedDeal: true });
    expect(isJustNow((await row(companyId)).dealStageSince)).toBe(true);
  });

  it("a deal that is already under way keeps its stage and its clock, and gains the source", async () => {
    const { paul, priya, companyId } = await scene();
    await setDealStage(companyId, "diligence");
    await age(companyId);
    await intro(paul.id, priya.id);
    expect(await row(companyId)).toMatchObject({ sourcePersonId: paul.id, dealStage: "diligence", dealStageSince: AGED });
  });

  it("never replaces a source that is already named, and gives no deal in passing", async () => {
    const { paul, priya, companyId } = await scene();
    const ana = await createPerson({ fullName: "Ana Lima", roles: ["co_investor"] });
    await setDealSource(companyId, ana.id);
    await intro(paul.id, priya.id);
    expect(await row(companyId)).toMatchObject({ sourcePersonId: ana.id, dealStage: null });
  });

  it("the first of two intros is the one that sent it", async () => {
    const { paul, priya, companyId } = await scene();
    const ana = await createPerson({ fullName: "Ana Lima", roles: ["co_investor"] });
    await intro(paul.id, priya.id);
    await age(companyId);
    await intro(ana.id, priya.id);
    expect(await row(companyId)).toMatchObject({ sourcePersonId: paul.id, dealStage: "new", dealStageSince: AGED });
  });

  it.each<CompanyKind>(["portfolio", "investor", "lp", "other"])("leaves a company that is %s alone", async (kind) => {
    const { paul, priya, companyId } = await scene(["operator"]);
    await updateCompany(companyId, { name: "Halcyon", kind });
    await intro(paul.id, priya.id);
    expect(await row(companyId)).toMatchObject({ kind, sourcePersonId: null, dealStage: null });
  });

  it("only an intro with an introduced person counts", async () => {
    const { paul, priya, companyId } = await scene();
    await intro(paul.id, null);
    await logInteraction({ personId: paul.id, type: "call", summary: "Talked about Halcyon" });
    // A person sent with a type that is not an intro is not stored as introduced, and sources nothing.
    await logInteraction({ personId: paul.id, type: "meeting", summary: "Coffee", introducedPersonId: priya.id });
    await logInteraction({ personId: priya.id, type: "meeting", summary: "First meeting" });
    expect(await row(companyId)).toMatchObject({ sourcePersonId: null, dealStage: null });
  });

  it("an intro to someone with no company changes no company", async () => {
    const { paul, companyId } = await scene();
    const solo = await createPerson({ fullName: "Kofi Mensah", roles: ["founder"] });
    await intro(paul.id, solo.id);
    expect(await row(companyId)).toMatchObject({ sourcePersonId: null, dealStage: null });
  });

  it("an intro in one owner's book never sources a company of the same name in another's", async () => {
    const { companyId } = await scene();
    actAs(OTHER);
    const theirs = await scene();
    await intro(theirs.paul.id, theirs.priya.id);
    actAs(OWNER);

    expect(await row(theirs.companyId)).toMatchObject({ userId: OTHER, sourcePersonId: theirs.paul.id, dealStage: "new" });
    expect(await row(companyId)).toMatchObject({ userId: OWNER, sourcePersonId: null, dealStage: null });
  });

  it("an interaction cannot be edited to name another owner's person as introduced", async () => {
    const { paul } = await scene();
    const { id } = await logInteraction({ personId: paul.id, type: "intro", summary: "Intro" });
    actAs(OTHER);
    const stranger = await createPerson({ fullName: "Stranger" });
    actAs(OWNER);
    await expect(updateInteraction(id, { introducedPersonId: stranger.id })).rejects.toThrow("Person not found");
  });
});
