import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, people } from "@/db/schema";
import type { DealStage, InteractionType, Role } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import { createCompany, markPassTold, setDealSource, setDealStage, updateCompany } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson, updatePerson } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { dealFlowText, dealsBoard, getCompany } from "@/server/queries/companies";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * What the review of the deal-flow pass found (spec 0007 sections 2 and 3),
 * through the real actions and the real loader: a pass the founder already
 * knows about, a deal nobody outside the company sent, a mistaken Invested put
 * right, and notes that are not conversations.
 */

const OWNER = "deal-review-user";
const OTHER = "deal-review-other";
const DAY_MS = 86_400_000;

let now: Date;
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: "UTC", defaultCadences: {} });
  await setShowAllFeatures(true);
  now = new Date();
});
afterAll(teardownDb);

const companyRow = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];

async function person(fullName: string, company: string | null, roles: Role[]): Promise<{ id: string; companyId: string }> {
  const { id } = await createPerson({ fullName, company, roles });
  const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
  return { id, companyId: row.companyId ?? "" };
}
const founder = (fullName: string, company: string) => person(fullName, company, ["founder"]);

async function atStage(companyId: string, stage: DealStage, daysAtStage: number): Promise<void> {
  await setDealStage(companyId, stage);
  await getDb().update(companies).set({ dealStageSince: ago(daysAtStage) }).where(eq(companies.id, companyId));
}

const talk = (personId: string, type: InteractionType, daysBack: number) => logInteraction({ personId, type, summary: "Caught up", occurredAt: ago(daysBack) });
const week = async () => thisWeek(await getDashboard(undefined, now), await ownerFeatures(OWNER), now);
const stepsOf = async (personId: string) => (await week()).steps.get(personId) ?? [];
const deal = (steps: NextStep[]) => steps.filter((s) => s.kind === "deal");
const loop = (steps: NextStep[]) => steps.filter((s) => s.kind === "source_loop");

describe("a pass the founder already knows about", () => {
  it("the step asks once, offers 'already told them', and stops when that is tapped", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    // The call that gave the pass was two days ago; the stage was recorded the day after.
    await talk(priya.id, "call", 2);
    await atStage(priya.companyId, "passed", 1);

    expect(deal(await stepsOf(priya.id))).toMatchObject([
      { title: "Tell Priya it's a pass, and why", why: "You passed on Halcyon yesterday; nothing logged with them since.", dealOffer: "told" },
    ]);

    await markPassTold(priya.companyId);
    expect((await companyRow(priya.companyId)).passToldAt).toBeInstanceOf(Date);
    expect(deal(await stepsOf(priya.id))).toEqual([]);

    // A second tap keeps the first moment, and the pass itself is untouched.
    const first = (await companyRow(priya.companyId)).passToldAt;
    await markPassTold(priya.companyId);
    expect(await companyRow(priya.companyId)).toMatchObject({ dealStage: "passed", passToldAt: first });
  });

  it("belongs to that pass: a deal reopened and passed on again asks again", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    await atStage(priya.companyId, "passed", 3);
    await markPassTold(priya.companyId);

    await setDealStage(priya.companyId, "met");
    expect((await companyRow(priya.companyId)).passToldAt).toBeNull();
    await atStage(priya.companyId, "passed", 0);
    expect(deal(await stepsOf(priya.id))).toMatchObject([{ title: "Tell Priya it's a pass, and why" }]);

    // Saving the same stage again (a resubmitted form) does not forget that they were told.
    await markPassTold(priya.companyId);
    await setDealStage(priya.companyId, "passed", { passReason: "Too early" });
    expect((await companyRow(priya.companyId)).passToldAt).toBeInstanceOf(Date);
  });

  it("a tap on a stale page changes nothing, and another owner's company is refused", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    await atStage(priya.companyId, "diligence", 3);
    await markPassTold(priya.companyId);
    expect(await companyRow(priya.companyId)).toMatchObject({ dealStage: "diligence", passToldAt: null });

    actAs(OTHER);
    await expect(markPassTold(priya.companyId)).rejects.toThrow("Company not found");
  });
});

describe("nobody at a company is credited with sending it", () => {
  it("the forms refuse someone who works there, in words that say what to do instead", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    const refusal = 'Priya Shah works at Halcyon. Leave "who sent it" empty for a deal that came to you directly.';
    await expect(setDealSource(priya.companyId, priya.id)).rejects.toThrow(refusal);
    await expect(updateCompany(priya.companyId, { name: "Halcyon", kind: "startup", sourcePersonId: priya.id })).rejects.toThrow(refusal);
    expect((await companyRow(priya.companyId)).sourcePersonId).toBeNull();

    // Someone outside it is still fine, on both.
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    await setDealSource(priya.companyId, paul.id);
    await updateCompany(priya.companyId, { name: "Halcyon", kind: "startup", sourcePersonId: paul.id });
    expect((await companyRow(priya.companyId)).sourcePersonId).toBe(paul.id);
  });

  it("an intro between two people at the same startup sources nothing and starts no deal", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    const omar = await person("Omar Ops", "Halcyon", ["operator"]);
    await logInteraction({ personId: priya.id, type: "intro", summary: "Meet my COO", introducedPersonId: omar.id });
    expect(await companyRow(priya.companyId)).toMatchObject({ sourcePersonId: null, dealStage: null });

    // The same intro from someone outside the company still sends the deal.
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    await logInteraction({ personId: paul.id, type: "intro", summary: "Meet Omar", introducedPersonId: omar.id });
    expect(await companyRow(priya.companyId)).toMatchObject({ sourcePersonId: paul.id, dealStage: "new" });
  });

  it("someone who later joins the company they sent is no longer worded as its source anywhere", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    await setDealSource(priya.companyId, paul.id);
    await atStage(priya.companyId, "new", 2);
    expect(deal(await stepsOf(priya.id))).toMatchObject([{ title: "Take Paul's intro to Halcyon" }]);

    // Paul joins Halcyon. The stored link stays; nothing reads him as an outsider who sent it.
    await updatePerson(paul.id, { fullName: "Paul Reyes", company: "Halcyon", roles: ["operator"] });
    await atStage(priya.companyId, "won", 1);
    const features = await ownerFeatures(OWNER);
    expect(deal(await stepsOf(priya.id))).toEqual([]);
    expect(loop(await stepsOf(paul.id))).toEqual([]);
    expect((await getCompany(priya.companyId, features, now))?.source).toBeNull();
    expect((await dealsBoard(features, now)).find((r) => r.company === "Halcyon")?.source).toBeNull();
    expect(await dealFlowText(features, now)).not.toContain("Paul");
  });
});

describe("a mistaken Invested, put right", () => {
  it("leaving Invested takes the Portfolio label back off; a portfolio company that was never won keeps it", async () => {
    const priya = await founder("Priya Shah", "Halcyon");
    await atStage(priya.companyId, "term_sheet", 3);
    await setDealStage(priya.companyId, "won");
    expect((await companyRow(priya.companyId)).kind).toBe("portfolio");
    await setDealStage(priya.companyId, "passed");
    expect(await companyRow(priya.companyId)).toMatchObject({ kind: "startup", dealStage: "passed" });

    // An existing portfolio company given a follow-on deal stays a portfolio company at every stage.
    const { id } = await createCompany({ name: "Okapi", kind: "portfolio" });
    await setDealStage(id, "met");
    await setDealStage(id, "diligence");
    expect((await companyRow(id)).kind).toBe("portfolio");
  });
});

describe("a note is not a conversation", () => {
  it("a note on the founder does not take their sent deal's intro as answered", async () => {
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    const priya = await founder("Priya Shah", "Halcyon");
    await setDealSource(priya.companyId, paul.id);
    await atStage(priya.companyId, "new", 2);
    await talk(priya.id, "note", 0);
    expect(deal(await stepsOf(priya.id))).toMatchObject([{ title: "Take Paul's intro to Halcyon", urgency: "now", score: 84 }]);

    await talk(priya.id, "email", 0);
    expect(deal(await stepsOf(priya.id))).toMatchObject([{ title: "Book a first call with Halcyon" }]);
  });

  it("a note on whoever sent a deal is not telling them how it went", async () => {
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    const priya = await founder("Priya Shah", "Halcyon");
    await setDealSource(priya.companyId, paul.id);
    await atStage(priya.companyId, "met", 3);
    await talk(paul.id, "note", 1);
    expect(loop(await stepsOf(paul.id))).toMatchObject([{ title: "Tell Paul how it's going with Halcyon" }]);

    await talk(paul.id, "call", 1);
    expect(loop(await stepsOf(paul.id))).toEqual([]);
  });

  it("a deal parked for later still owes its sender a word", async () => {
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    const priya = await founder("Priya Shah", "Halcyon");
    await setDealSource(priya.companyId, paul.id);
    await atStage(priya.companyId, "tracking", 2);
    expect(loop(await stepsOf(paul.id))).toMatchObject([
      { title: "Tell Paul it's too early for Halcyon, and when you'll look again", why: "You parked Halcyon, which they sent you, 2 days ago.", urgency: "soon", score: 62 },
    ]);
  });
});

describe("what the second look at the deal rules found", () => {
  it("a new check-back day within a week of the call settles the step, and comes round again", async () => {
    const quinn = await founder("Quinn Adeyemi", "Quillon");
    await atStage(quinn.companyId, "tracking", 90);
    const on = (days: number) => new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);
    await getDb().update(companies).set({ revisitOn: on(-1), revisitSetAt: ago(90) }).where(eq(companies.id, quinn.companyId));
    await talk(quinn.id, "call", 0);
    expect(deal(await stepsOf(quinn.id))).toMatchObject([{ title: "Decide on Quillon: back in the pipeline, a new day, or a pass" }]);

    await setDealStage(quinn.companyId, "tracking", { revisitOn: on(6) });
    expect((await companyRow(quinn.companyId)).revisitSetAt).toBeInstanceOf(Date);
    expect(deal(await stepsOf(quinn.id))).toEqual([]);
    // Saving the form again with the same day is not picking a new one.
    await getDb().update(companies).set({ revisitSetAt: ago(6), revisitOn: on(0) }).where(eq(companies.id, quinn.companyId));
    await setDealStage(quinn.companyId, "tracking", { revisitOn: on(0) });
    expect((await companyRow(quinn.companyId)).revisitSetAt).toEqual(ago(6));
    await setDealStage(quinn.companyId, "met");
    expect(await companyRow(quinn.companyId)).toMatchObject({ revisitOn: null, revisitSetAt: null });
  });

  it("a new round in a company already held stays in the portfolio, whatever becomes of it", async () => {
    const { companyId } = await founder("Priya Shah", "Halcyon");
    const kind = async () => (await companyRow(companyId)).kind;
    await atStage(companyId, "won", 200);
    expect(await kind()).toBe("portfolio");
    await setDealStage(companyId, "diligence");
    expect(await kind()).toBe("portfolio");
    // A mistaken tap on Invested during that round, put right at once.
    await setDealStage(companyId, "won");
    await setDealStage(companyId, "term_sheet");
    expect(await kind()).toBe("portfolio");
    await setDealStage(companyId, "passed");
    expect(await kind()).toBe("portfolio");
    // On a startup the same mistake goes back to a startup.
    const petrel = await founder("Mateo Rivera", "Petrel");
    await setDealStage(petrel.companyId, "won");
    await setDealStage(petrel.companyId, "term_sheet");
    expect(await companyRow(petrel.companyId)).toMatchObject({ kind: "startup", kindBeforeWon: null });
  });

  it("the company's own card shows what the deal needs when the founder's page leads with something else", async () => {
    const dana = await founder("Dana Okoro", "Driftwood");
    await updatePerson(dana.id, { fullName: "Dana Okoro", company: "Driftwood", roles: ["founder"], cadenceDays: 30 });
    await talk(dana.id, "meeting", 90);
    await atStage(dana.companyId, "passed", 1);
    expect((await stepsOf(dana.id))[0].kind).toBe("reach_out");
    const detail = await getCompany(dana.companyId, await ownerFeatures(OWNER), now);
    expect(detail?.step).toMatchObject({ kind: "deal", title: "Tell Dana it's a pass, and why", dealOffer: "told" });
  });

  it("the company form saves when whoever sent the deal has since joined the company", async () => {
    const { companyId } = await founder("Priya Shah", "Halcyon");
    const paul = await person("Paul Reyes", "Riverbend", ["deal_source"]);
    await setDealSource(companyId, paul.id);
    await updatePerson(paul.id, { fullName: "Paul Reyes", company: "Halcyon", roles: ["deal_source"] });
    await updateCompany(companyId, { name: "Halcyon", kind: "startup", sector: "Fintech", sourcePersonId: paul.id });
    expect(await companyRow(companyId)).toMatchObject({ sector: "Fintech", sourcePersonId: paul.id });
    // Recording someone who works there is still refused.
    await setDealSource(companyId, null);
    await expect(updateCompany(companyId, { name: "Halcyon", kind: "startup", sourcePersonId: paul.id })).rejects.toThrow("Paul Reyes works at Halcyon.");
  });
});
