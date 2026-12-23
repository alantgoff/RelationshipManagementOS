import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gatherBriefData } from "@/agent/brief";
import { buildWorkingSet } from "@/agent/context";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentTurns, companies, people, userSettings } from "@/db/schema";
import type { DealStage, InteractionType, Role } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import { addDays, localDate } from "@/lib/time";
import { advanceDealStage, createCompany, setDealSource, setDealStage, updateCompany } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { dealFlowText, dealsBoard } from "@/server/queries/companies";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0007 with its packages joined: companies and deals are written through
 * the real actions, read through the real loader, and decided by the shared
 * model, at the level the owner has reached. Stage clocks are dated in the
 * database, since the app stamps every move with the present.
 */

const OWNER = "deal-flow-user";
const TZ = "UTC";
const DAY_MS = 86_400_000;

// One moment per test, so a run that straddles midnight still counts whole days.
let now: Date;
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
/** "Mar 3", as a step's why writes a day. */
const monthDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: TZ, defaultCadences: {} });
  now = new Date();
});
afterAll(teardownDb);

const companyRow = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];

/** Someone added with their company typed on their record; the company is linked or created by that. */
async function person(fullName: string, company: string | null, roles: Role[], cadenceDays?: number): Promise<{ id: string; companyId: string }> {
  const { id } = await createPerson({ fullName, company, roles, cadenceDays });
  const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
  return { id, companyId: row.companyId ?? "" };
}
const founder = (fullName: string, company: string) => person(fullName, company, ["founder"]);

/** Date a company's stage clock: it reached its stage `daysAtStage` days ago. */
const clock = (companyId: string, daysAtStage: number) => getDb().update(companies).set({ dealStageSince: ago(daysAtStage) }).where(eq(companies.id, companyId));

/** Put a company at a stage as the deal card does, as of `daysAtStage` days ago. */
async function atStage(companyId: string, stage: DealStage, daysAtStage: number, opts: Parameters<typeof setDealStage>[2] = {}): Promise<void> {
  await setDealStage(companyId, stage, opts);
  await clock(companyId, daysAtStage);
}

const talk = (personId: string, type: InteractionType, daysBack: number, summary = "Caught up") =>
  logInteraction({ personId, type, summary, occurredAt: ago(daysBack) });

/** This week as the home page loads it: the owner's own level decides what the model may say. */
const week = async () => thisWeek(await getDashboard(undefined, now), await ownerFeatures(OWNER), now);
const names = (rows: { fullName: string }[]) => rows.map((p) => p.fullName);
const ofKind = (steps: NextStep[] | undefined, kind: NextStep["kind"]) => (steps ?? []).filter((s) => s.kind === kind);

let n = 0;
/** Run one of the assistant's tools as the owner, at the same moment the web is read. */
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER }).returning({ id: agentTurns.id });
  const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now, tz: TZ };
  const out = await runAsOwner(OWNER, "eval", () => executeToolCall({ id: `df${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx));
  expect(out.ok, out.text).toBe(true);
  return out.text;
}

/** The people a whats_due answer lists as needing attention, in order, each with the line it gave them. */
const attention = (due: string) =>
  due
    .split("\n\n")[0]
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((line) => ({ name: line.slice(2).split(" [")[0], line }));

describe("VC-3: a deal's step belongs to the company's lead contact, and to nobody else there", () => {
  /** Halcyon with an operator added first and its founder second: the founder leads. */
  async function halcyon() {
    const omar = await person("Omar Ops", "Halcyon", ["operator"]);
    const priya = await person("Priya Shah", "halcyon", ["founder"]);
    expect(priya.companyId).toBe(omar.companyId);
    await setShowAllFeatures(true);
    return { omar: omar.id, priya: priya.id, companyId: priya.companyId };
  }

  const DECIDE = "Decide on Halcyon: a next meeting, or a clear pass";
  it.each<[DealStage, number, Pick<NextStep, "title" | "why" | "urgency" | "score" | "dealOffer"> | null]>([
    // Nothing is logged with the founder, so this is also their first contact: one step, at the first contact's rank (60).
    ["new", 6, { title: "Reach out to Halcyon", why: "New in your deal flow 6 days ago; nothing logged yet.", urgency: "soon", score: 60 }],
    ["new", 7, { title: "Reach out to Halcyon", why: "New in your deal flow 7 days ago; nothing logged yet.", urgency: "now", score: 66 }],
    // No meeting is logged with anyone there, so Met goes by the day the stage was set.
    ["met", 6, { title: "Send Halcyon a follow-up and decide the next step", why: "At Met since 6 days ago.", urgency: "later", score: 30 }],
    ["met", 7, { title: DECIDE, why: "It's been 7 days at Met.", urgency: "soon", score: 68, dealOffer: "open" }],
    ["met", 14, { title: DECIDE, why: "14 days at Met: founders remember a slow no.", urgency: "now", score: 76, dealOffer: "open" }],
    ["diligence", 6, null],
    ["diligence", 7, { title: "Move Halcyon's diligence forward", why: "In diligence for 7 days; last conversation 7 days ago.", urgency: "soon", score: 70 }],
    ["diligence", 21, { title: "Move Halcyon's diligence forward", why: "In diligence for 21 days; last conversation 21 days ago.", urgency: "now", score: 77 }],
    ["partner_meeting", 2, null],
    ["partner_meeting", 3, { title: "Give Halcyon an answer after the partner meeting", why: "At partner meeting for 3 days.", urgency: "now", score: 82 }],
    ["term_sheet", 1, null],
    ["term_sheet", 2, { title: "Close Halcyon: where is the term sheet?", why: "Term sheet out for 2 days.", urgency: "now", score: 88 }],
    ["passed", 14, { title: "Tell Priya it's a pass, and why", why: "You passed on Halcyon 14 days ago; nothing logged with them since.", urgency: "soon", score: 63, dealOffer: "told" }],
    ["passed", 15, null],
    ["won", 3, null],
    ["lost", 3, null],
  ])("%s for %i days", async (stage, days, expected) => {
    const { omar, priya, companyId } = await halcyon();
    await atStage(companyId, stage, days);

    const { steps } = await week();
    expect(ofKind(steps.get(priya), "deal")).toEqual(expected ? [{ kind: "deal", ...expected, companyId, company: "Halcyon" }] : []);
    // The colleague keeps their ordinary step and hears nothing of the deal.
    expect(steps.get(omar)?.map((s) => [s.kind, s.company])).toEqual([["first_contact", undefined]]);
  });

  it("a call with a colleague counts for the company, and the one-tap move it offers goes to the lead", async () => {
    const { omar, priya, companyId } = await halcyon();
    await atStage(companyId, "new", 5);
    await talk(omar, "call", 1);

    const before = await week();
    const [step] = ofKind(before.steps.get(priya), "deal");
    expect(step).toEqual({ kind: "deal", title: "Move Halcyon to Met", why: "You spoke yesterday, but the deal still says New.", urgency: "soon", score: 64, dealStageTo: "met", companyId, company: "Halcyon" });
    expect(ofKind(before.steps.get(omar), "deal")).toEqual([]);

    expect(await advanceDealStage(companyId, "new", step.dealStageTo!)).toEqual({ moved: true, stage: "met" });
    // A second tap, from a page that still shows New, changes nothing.
    expect(await advanceDealStage(companyId, "new", "met")).toEqual({ moved: false, stage: "met" });
    const after = await week();
    expect(ofKind(after.steps.get(priya), "deal")).toMatchObject([{ title: "Send Halcyon a follow-up and decide the next step", why: "You spoke yesterday.", urgency: "later", score: 30 }]);
    expect(ofKind(after.steps.get(omar), "deal")).toEqual([]);
  });

  it("a company being tracked asks its lead to check back as the day comes", async () => {
    const { omar, priya, companyId } = await halcyon();
    const today = localDate(now, TZ);
    const checkBack = async (revisitOn: string) => {
      await atStage(companyId, "tracking", 60, { revisitOn });
      const { steps } = await week();
      expect(ofKind(steps.get(omar), "deal")).toEqual([]);
      return ofKind(steps.get(priya), "deal").map(({ title, why, urgency, score }) => ({ title, why, urgency, score }));
    };
    const title = "Check back with Halcyon";
    expect(await checkBack(addDays(today, 8))).toEqual([]);
    expect(await checkBack(addDays(today, 7))).toEqual([{ title, why: `You planned to check back on ${monthDay(addDays(today, 7))}.`, urgency: "soon", score: 62 }]);
    expect(await checkBack(today)).toEqual([{ title, why: `You planned to check back on ${monthDay(today)}.`, urgency: "now", score: 72 }]);
    expect(await checkBack(addDays(today, -2))).toEqual([{ title, why: `You planned to check back on ${monthDay(addDays(today, -2))}; that was 2 days ago.`, urgency: "now", score: 72 }]);
  });
});

describe("closing the loop with whoever sent a deal", () => {
  it("VC-4: they are on This week once the deal moves, until a conversation with them is logged", async () => {
    await setShowAllFeatures(true);
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    await talk(paul.id, "call", 5);
    const priya = await founder("Priya Shah", "Halcyon");
    const { companyId } = priya;
    await setDealSource(companyId, paul.id);
    await atStage(companyId, "new", 4);

    // A deal still at New asks its founder, and owes whoever sent it nothing yet.
    const sent = await week();
    expect(names(sent.rows)).toEqual(["Priya Shah"]);
    expect(sent.steps.get(priya.id)?.[0]).toMatchObject({ kind: "deal", title: "Take Paul's intro to Halcyon", why: "Paul sent you Halcyon 4 days ago.", urgency: "now", score: 84 });
    expect(ofKind(sent.steps.get(paul.id), "source_loop")).toEqual([]);

    expect(await advanceDealStage(companyId, "new", "met")).toEqual({ moved: true, stage: "met" });
    await clock(companyId, 0);
    const moved = await week();
    expect(names(moved.rows)).toEqual(["Paul Reyes", "Priya Shah"]);
    expect(moved.steps.get(paul.id)?.[0]).toEqual({
      kind: "source_loop",
      title: "Tell Paul how it's going with Halcyon",
      why: "Halcyon, which they sent you, moved to Met today.",
      urgency: "soon",
      score: 62,
      companyId,
      company: "Halcyon",
    });

    await logInteraction({ personId: paul.id, type: "call", summary: "Told Paul where Halcyon stands", occurredAt: now });
    const told = await week();
    expect(names(told.rows)).toEqual(["Priya Shah"]);
    expect(told.steps.get(paul.id)?.map((s) => s.kind)).toEqual(["all_good"]);
  });

  it("VC-12: an intro to a founder says who sent the deal, and they hear how it went once it moves", async () => {
    await setShowAllFeatures(true);
    const paul = await person("Paul Reyes", null, ["deal_source"]);
    const priya = await founder("Priya Shah", "Halcyon");
    const { companyId } = priya;
    expect(await companyRow(companyId)).toMatchObject({ kind: "startup", sourcePersonId: null, dealStage: null });

    await logInteraction({ personId: paul.id, type: "intro", summary: "Intro to Priya at Halcyon", introducedPersonId: priya.id, occurredAt: ago(2) });
    expect(await companyRow(companyId)).toMatchObject({ kind: "startup", sourcePersonId: paul.id, dealStage: "new" });
    const introduced = await week();
    expect(names(introduced.rows)).toEqual(["Priya Shah"]);
    expect(ofKind(introduced.steps.get(priya.id), "deal")).toMatchObject([{ title: "Take Paul's intro to Halcyon", why: "Paul sent you Halcyon 2 days ago.", urgency: "now", score: 91 }]);
    // Answering the intro and taking the deal are one act: it shows once, in the deal's words, at the intro's rank.
    expect(introduced.steps.get(priya.id)?.map((s) => s.kind)).toEqual(["deal"]);
    expect(ofKind(introduced.steps.get(paul.id), "source_loop")).toEqual([]);

    // The first meeting: the log has outrun the stage, and one tap puts it right.
    await logInteraction({ personId: priya.id, type: "meeting", summary: "First meeting", occurredAt: now });
    const [catchUp] = ofKind((await week()).steps.get(priya.id), "deal");
    expect(catchUp).toMatchObject({ title: "Move Halcyon to Met", why: "You spoke today, but the deal still says New.", dealStageTo: "met" });
    expect(await advanceDealStage(companyId, "new", catchUp.dealStageTo!)).toEqual({ moved: true, stage: "met" });
    await clock(companyId, 0);

    const moved = await week();
    expect(names(moved.rows)).toEqual(["Paul Reyes"]);
    expect(moved.steps.get(paul.id)?.map((s) => [s.kind, s.title, s.score])).toEqual([
      ["source_loop", "Tell Paul how it's going with Halcyon", 62],
      ["close_intro_loop", "Thank Paul and say how it went with Priya", 55],
    ]);
    expect(moved.steps.get(paul.id)?.[0]).toMatchObject({ why: "Halcyon, which they sent you, moved to Met today.", urgency: "soon", companyId, company: "Halcyon" });

    await logInteraction({ personId: paul.id, type: "call", summary: "Thanked Paul and told him how it went", occurredAt: now });
    const told = await week();
    expect(told.rows).toEqual([]);
    expect(told.steps.get(paul.id)?.map((s) => s.kind)).toEqual(["all_good"]);
  });
});

/** A pipeline with something waiting at several stages, something that can wait, and a company with nobody attached. */
async function pipeline() {
  const paul = await person("Paul Reyes", null, ["deal_source"]);
  await talk(paul.id, "call", 6);
  const lou = await founder("Lou Lane", "Loom Labs");
  await updateCompany(lou.companyId, { name: "Loom Labs", kind: "startup", round: "seed", sector: "Fintech", sourcePersonId: paul.id });
  await atStage(lou.companyId, "new", 1);
  const zed = await founder("Zed Zephyr", "Zephyr");
  await talk(zed.id, "meeting", 9, "First meeting");
  await atStage(zed.companyId, "met", 9);
  const tara = await founder("Tara Tide", "Tidepool Energy");
  await talk(tara.id, "meeting", 3, "Diligence call");
  await setDealSource(tara.companyId, paul.id);
  await atStage(tara.companyId, "diligence", 2);
  const priya = await founder("Priya Shah", "Halcyon");
  await atStage(priya.companyId, "term_sheet", 4);
  return { paul, lou, zed, tara, priya };
}

describe("the Deals page's notes for the Monday meeting", () => {
  it("lists what is waiting on the owner with the step each lead contact's row shows", async () => {
    await setShowAllFeatures(true);
    const { lou, zed, priya } = await pipeline();
    const quinn = await founder("Quinn Quill", "Quill");
    await atStage(quinn.companyId, "tracking", 40, { revisitOn: localDate(now, TZ) });
    const sam = await founder("Sam Summit", "Summit");
    await atStage(sam.companyId, "won", 2);
    const dana = await founder("Dana Dropped", "Dropped");
    await atStage(dana.companyId, "passed", 3, { passReason: "Too early for us" });
    // Nobody is attached, so nothing is asked of anyone, however long the term sheet has been out.
    const empty = await createCompany({ name: "Empty Co", kind: "startup" });
    await atStage(empty.id, "term_sheet", 9);
    // Zephyr's stage says two weeks, but they last spoke 9 days ago: a decision is owed soon, not yet urgently.
    await atStage(zed.companyId, "met", 14);

    const features = await ownerFeatures(OWNER);
    const text = await dealFlowText(features, now);
    const [header, ...sections] = text.split("\n\n");
    expect(header).toMatch(/^Deal flow, week of [A-Z][a-z]{2} \d{1,2}$/);
    expect(sections).toEqual([
      "New (1)\n- Loom Labs · Seed · Fintech, from Paul Reyes",
      "Moved (4)\n- Tidepool Energy → Diligence\n- Halcyon → Term sheet\n- Summit → Invested\n- Dropped → Passed",
      [
        "Waiting on me (3)",
        "- Take Paul's intro to Loom Labs",
        "- Close Halcyon: where is the term sheet?",
        "- Check back with Quill",
      ].join("\n"),
    ]);

    // The board behind the notes: a deal's step there is the one its lead contact's row leads with on This week.
    const [board, { steps }] = await Promise.all([dealsBoard(features, now), week()]);
    expect(board.map((r) => [r.company, r.stage, r.lead?.name ?? null])).toEqual([
      ["Loom Labs", "new", "Lou Lane"],
      ["Zephyr", "met", "Zed Zephyr"],
      ["Tidepool Energy", "diligence", "Tara Tide"],
      ["Empty Co", "term_sheet", null],
      ["Halcyon", "term_sheet", "Priya Shah"],
      ["Summit", "won", "Sam Summit"],
      ["Dropped", "passed", "Dana Dropped"],
      ["Quill", "tracking", "Quinn Quill"],
    ]);
    const dealt = board.filter((r) => r.step?.kind === "deal");
    expect(dealt.map((r) => [r.company, r.step?.urgency, r.step?.score])).toEqual([
      ["Loom Labs", "now", 84],
      ["Zephyr", "soon", 68],
      ["Halcyon", "now", 88],
      ["Dropped", "soon", 63],
      ["Quill", "now", 72],
    ]);
    for (const r of dealt) expect(r.step, r.company).toEqual(steps.get(r.lead!.id)?.[0]);
    expect(dealt.map((r) => r.step?.companyId).slice(0, 3)).toEqual([lou.companyId, zed.companyId, priya.companyId]);
    expect(board.find((r) => r.company === "Empty Co")?.step).toBeNull();
  });
});

describe("VC-10: the web and the assistant agree when deals are in play", () => {
  it("whats_due, the brief, the context and get_person give This week's people, order and next steps", async () => {
    await setShowAllFeatures(true);
    const { paul, priya } = await pipeline();
    const dev = await person("Dev Due", null, [], 30);
    await logInteraction({ personId: dev.id, type: "call", summary: "Call", occurredAt: ago(40), followUps: [{ description: "send the memo", dueAt: ago(2) }] });
    const wes = await person("Wes Cold", "Northstar Ventures", ["co_investor"]);
    await talk(wes.id, "call", 100);

    const web = await week();
    const top = (id: string) => web.steps.get(id)![0];
    expect(web.rows.map((p) => [p.fullName, top(p.id).kind, top(p.id).title])).toEqual([
      ["Dev Due", "keep_promise", "Send the memo"],
      ["Priya Shah", "deal", "Close Halcyon: where is the term sheet?"],
      ["Lou Lane", "deal", "Take Paul's intro to Loom Labs"],
      ["Zed Zephyr", "deal", "Decide on Zephyr: a next meeting, or a clear pass"],
      ["Paul Reyes", "source_loop", "Tell Paul how it's going with Tidepool Energy"],
      ["Wes Cold", "reach_out", "Compare notes on a deal you're looking at"],
    ]);
    expect(web.later).toEqual([]);

    // whats_due: the same people in the same order, each with the step their row shows.
    const due = await tool("whats_due");
    expect(due.split("\n")[0]).toBe("Needs attention (6, most urgent first):");
    const listed = attention(due);
    expect(listed.map((l) => l.name)).toEqual(names(web.rows));
    web.rows.forEach((p, i) => expect(listed[i].line).toContain(` · next: ${top(p.id).title}`));

    // The brief leaves the promise to its own line and leads with the next three, in order.
    const brief = await runAsOwner(OWNER, "cron", () => gatherBriefData(OWNER, now, TZ));
    expect(brief.reachOut.map((p) => [p.name, p.nextStep])).toEqual(web.rows.slice(1, 4).map((p) => [p.fullName, top(p.id).title]));
    expect(brief).toMatchObject({ needAttentionTotal: 6, dueToday: [{ text: "send the memo", person: "Dev Due", overdue: true }] });

    // The context every turn starts from names the first five.
    const context = await runAsOwner(OWNER, "eval", () => buildWorkingSet({ userId: OWNER, now, tz: TZ, recentTexts: [] }));
    const [count, mostUrgent] = context.text.split("\n").find((l) => l.includes("need attention"))!.split("most urgent: ");
    expect(count).toBe("- 6 people need attention; ");
    expect([...mostUrgent.matchAll(/(?:^|, )([^,[]+) \[[0-9a-f]{8}\]/g)].map((m) => m[1])).toEqual(names(web.rows).slice(0, 5));

    // A person's dossier leads with the step their page shows, and its reason.
    for (const id of [priya.id, paul.id]) {
      const dossier = (await tool("get_person", { person_id: shortId(id) })).split("\n");
      expect(dossier[1]).toBe(`Next step: ${top(id).title} (${top(id).why})`);
    }
    expect(top(paul.id).why).toBe("Tidepool Energy, which they sent you, moved to Diligence 2 days ago.");
    expect(top(priya.id).why).toBe("Term sheet out for 4 days.");
  });
});

describe("deal steps follow the level; the deal is there at any level", () => {
  const atLevel = (level: number) => getDb().insert(userSettings).values({ userId: OWNER, level }).onConflictDoUpdate({ target: userSettings.userId, set: { level } });

  it("below level 3 with show-all off, nobody gets a deal step or a word back to whoever sent it", async () => {
    const { paul, priya } = await pipeline();
    const everyone = async () => [...(await week()).steps.values()].flat();

    for (const level of [1, 2]) {
      await atLevel(level);
      expect((await ownerFeatures(OWNER)).dealFlow).toBe(false);
      const steps = await everyone();
      expect(steps.filter((s) => s.kind === "deal" || s.kind === "source_loop" || s.company != null || s.dealStageTo != null)).toEqual([]);
      // The founder is still someone to get in touch with, by the ordinary rules.
      expect((await week()).steps.get(priya.id)?.map((s) => [s.kind, s.title])).toEqual([["first_contact", "Get in touch"]]);
      expect(await tool("whats_due")).not.toContain(" · next: ");
    }
    // The deal itself is on file all along, and the Deals page's data shows it, without a deal step.
    expect(await companyRow(priya.companyId)).toMatchObject({ dealStage: "term_sheet", kind: "startup" });
    const locked = await dealsBoard(await ownerFeatures(OWNER), now);
    expect(locked.map((r) => [r.company, r.stage])).toEqual([
      ["Loom Labs", "new"],
      ["Zephyr", "met"],
      ["Tidepool Energy", "diligence"],
      ["Halcyon", "term_sheet"],
    ]);
    expect(locked.filter((r) => r.step?.kind === "deal" || r.step?.kind === "source_loop")).toEqual([]);

    await atLevel(3);
    expect((await ownerFeatures(OWNER)).dealFlow).toBe(true);
    const unlocked = await week();
    expect(unlocked.steps.get(priya.id)?.[0]).toMatchObject({ kind: "deal", title: "Close Halcyon: where is the term sheet?", urgency: "now", score: 88 });
    expect(unlocked.steps.get(paul.id)?.[0]).toMatchObject({ kind: "source_loop", title: "Tell Paul how it's going with Tidepool Energy" });
    expect(await tool("whats_due")).toContain(" · next: Close Halcyon: where is the term sheet?");

    // Show-all does the same from level 1.
    await atLevel(1);
    await setShowAllFeatures(true);
    expect((await week()).steps.get(priya.id)?.[0]).toMatchObject({ kind: "deal", score: 88 });
  });
});
