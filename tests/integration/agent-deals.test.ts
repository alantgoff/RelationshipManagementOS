import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { BriefData } from "@/agent/brief";
import type { ChatRequest } from "@/agent/llm";
import { createBindingCode } from "@/agent/store";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentTurns, companies, people } from "@/db/schema";
import type { DealStage, Role } from "@/domain/enums";
import { archiveCompany, setDealSource, setDealStage } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";
import { FakeLine, makeDeps, say, scriptedModel, text, THURSDAY_11AM_NY, toolCall, toolResults } from "./agent-harness";

/**
 * Spec 0007 section 6, the assistant's read side: a dossier names the person's
 * company, its kind and its deal stage, and for someone who sends deals where
 * each one stands; whats_due, the brief and the per-turn context carry deal and
 * source steps in words that read in a text message, with the company named.
 * Companies and deals are written through the real actions; stage clocks are
 * dated in the database, since the app stamps every move with the present.
 */

const OWNER = "owner-agent-deals";
const NY = "America/New_York";
const NOW = THURSDAY_11AM_NY;
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: NY, defaultCadences: {} });
});
afterAll(teardownDb);

/** Someone added with their company typed on their record, which links or creates the company. */
async function person(fullName: string, company: string, roles: Role[], title?: string): Promise<{ id: string; companyId: string }> {
  const { id } = await createPerson({ fullName, company, roles, title });
  const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
  return { id, companyId: row.companyId! };
}

/** Put a company at a stage as the deal card does, as of `daysAtStage` days before the test's clock. */
async function atStage(companyId: string, stage: DealStage, daysAtStage: number, opts: Parameters<typeof setDealStage>[2] = {}): Promise<void> {
  await setDealStage(companyId, stage, opts);
  await getDb().update(companies).set({ dealStageSince: ago(daysAtStage) }).where(eq(companies.id, companyId));
}

/**
 * A small pipeline. Halcyon's term sheet has been out four days; Paul sent Loom
 * Labs yesterday and nothing is logged; Tidepool Energy, which he also sent,
 * moved to Diligence two days ago and he has not heard; Driftwood was passed on
 * three days ago and nobody has told its founder.
 */
async function pipeline() {
  const paul = await person("Paul Reyes", "Riverbend Angels", ["deal_source"]);
  await logInteraction({ personId: paul.id, type: "call", summary: "Traded notes on seed rounds", occurredAt: ago(6) });
  const priya = await person("Priya Shah", "Halcyon", ["founder"], "CEO");
  await atStage(priya.companyId, "term_sheet", 4);
  const lou = await person("Lou Lane", "Loom Labs", ["founder"]);
  await setDealSource(lou.companyId, paul.id);
  await atStage(lou.companyId, "new", 1);
  const tara = await person("Tara Tide", "Tidepool Energy", ["founder"]);
  await logInteraction({ personId: tara.id, type: "meeting", summary: "Diligence session", occurredAt: ago(3) });
  await setDealSource(tara.companyId, paul.id);
  await atStage(tara.companyId, "diligence", 2);
  const dana = await person("Dana Dropped", "Driftwood", ["founder"]);
  await atStage(dana.companyId, "passed", 3, { passReason: "Too early for us" });
  return { paul, priya, lou, tara, dana };
}

let n = 0;
/** Run one of the assistant's tools as the owner, at the test's clock. */
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER }).returning({ id: agentTurns.id });
  const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: NOW, tz: NY };
  const out = await runAsOwner(OWNER, "eval", () => executeToolCall({ id: `ad${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx));
  expect(out.ok, out.text).toBe(true);
  return out.text;
}
const dossier = async (id: string) => (await tool("get_person", { person_id: shortId(id) })).split("\n");

/** The owner's phone bound to a fake line, with a model that plays `steps`. */
async function bound(steps: Parameters<typeof scriptedModel>[0]) {
  const line = new FakeLine();
  const model = scriptedModel(steps);
  const deps = makeDeps(line, model.llm, NOW);
  const { code } = await createBindingCode(OWNER, "test", NOW);
  expect((await text(deps, code)).status).toBe("bound");
  line.sent = [];
  return { line, model, deps };
}

/** The line of the per-turn context that says who needs attention. */
const contextLine = (req: ChatRequest) => String(req.messages.at(-1)?.content).split("\n").find((l) => / needs? attention/.test(l));
/** The data the brief's model was handed. */
const briefData = (req: ChatRequest) => JSON.parse(String(req.messages[1].content).replace(/^[^\n]*\n/, "")) as BriefData;

describe("a person's dossier (spec 0007 section 6)", () => {
  it("names the company, its kind and its deal stage, after the next step", async () => {
    await setShowAllFeatures(true);
    const { priya, tara } = await pipeline();
    const omar = await person("Omar Ops", "halcyon", ["operator"], "COO");
    const wes = await person("Wes West", "Northstar Ventures", ["co_investor"]);
    const grace = await person("Grace Okafor", "Okafor Endowment", ["prospective_lp"]);

    // The deal speaks for the company: no separate "first contact" beside it.
    expect((await dossier(priya.id)).slice(0, 3)).toEqual([
      `Priya Shah [${shortId(priya.id)}] · Founder · CEO at Halcyon · never contacted, every 45d`,
      "Next step: Close Halcyon: where is the term sheet? (Term sheet out for 4 days.)",
      "Company: Halcyon · Startup · deal stage Term sheet",
    ]);
    // A colleague who does not lead the deal is told the same about the company, and is not asked to close it.
    const colleague = await dossier(omar.id);
    expect(colleague).toContain("Company: Halcyon · Startup · deal stage Term sheet");
    expect(colleague[1]).toBe("Next step: Learn what they do best and what they'd want next (Nothing logged with Omar yet.)");
    expect(await dossier(tara.id)).toContain("Company: Tidepool Energy · Startup · deal stage Diligence");
    // No deal, no stage: the kind alone.
    expect(await dossier(wes.id)).toContain("Company: Northstar Ventures · Investor");
    expect(await dossier(grace.id)).toContain("Company: Okafor Endowment · LP");
  });

  it("follows the deal: an investment is a portfolio company, and an archived company carries no deal", async () => {
    await setShowAllFeatures(true);
    const { priya, dana } = await pipeline();
    await atStage(priya.companyId, "won", 1);
    expect(await dossier(priya.id)).toContain("Company: Halcyon · Portfolio · deal stage Invested");
    await archiveCompany(dana.companyId);
    expect(await dossier(dana.id)).toContain("Company: Driftwood · Startup");
  });

  it("lists the deals someone sent with where each stands, latest move first", async () => {
    await setShowAllFeatures(true);
    const { paul } = await pipeline();
    expect((await dossier(paul.id)).slice(0, 4)).toEqual([
      `Paul Reyes [${shortId(paul.id)}] · Deal source · Riverbend Angels · fresh, last contact 2026-09-18, every 30d`,
      "Next step: Tell Paul how it's going with Tidepool Energy (Tidepool Energy, which they sent you, moved to Diligence 2 days ago.)",
      "Company: Riverbend Angels · Other",
      "Deals they sent you, latest move first: Loom Labs (New), Tidepool Energy (Diligence)",
    ]);

    // Someone who sends many: the latest six, and a count of the rest.
    for (let i = 1; i <= 6; i++) {
      const founder = await person(`Founder ${i}`, `Startup ${i}`, ["founder"]);
      await setDealSource(founder.companyId, paul.id);
      await atStage(founder.companyId, "met", 10 + i);
    }
    expect(await dossier(paul.id)).toContain(
      "Deals they sent you, latest move first: Loom Labs (New), Tidepool Energy (Diligence), Startup 1 (Met), Startup 2 (Met), Startup 3 (Met), Startup 4 (Met), and 2 more",
    );
  });

  it("never shows another owner's company or deals", async () => {
    await setShowAllFeatures(true);
    const { paul, priya } = await pipeline();
    actAs("someone-else");
    const theirs = await person("Priya Shah", "Halcyon", ["founder"]);
    await setDealStage(theirs.companyId, "won");
    const theirSource = await person("Paul Reyes", "Riverbend Angels", ["deal_source"]);
    await setDealSource(theirs.companyId, theirSource.id);
    actAs(OWNER);

    expect(await dossier(priya.id)).toContain("Company: Halcyon · Startup · deal stage Term sheet");
    expect((await dossier(paul.id)).find((l) => l.startsWith("Deals they sent you"))).toBe("Deals they sent you, latest move first: Loom Labs (New), Tidepool Energy (Diligence)");
  });

  it("shows the company and its deal at level 1, where the deal proposes no step", async () => {
    const { paul, priya } = await pipeline();
    expect((await ownerFeatures(OWNER)).dealFlow).toBe(false);
    expect((await dossier(priya.id)).slice(1, 3)).toEqual(["Next step: Get in touch (Nothing logged with Priya yet.)", "Company: Halcyon · Startup · deal stage Term sheet"]);
    expect(await dossier(paul.id)).toContain("Deals they sent you, latest move first: Loom Labs (New), Tidepool Energy (Diligence)");
  });

  it("leaves find_people rows as terse as they were", async () => {
    await setShowAllFeatures(true);
    const { priya } = await pipeline();
    expect(await tool("find_people", { query: "Halcyon" })).toBe(`1 match:\n- Priya Shah [${shortId(priya.id)}] · Founder · CEO at Halcyon · never contacted, every 45d`);
  });
});

describe("deal and source steps by text (spec 0007 section 6)", () => {
  it("whats_due, the context, a dossier and the brief carry them, with the company named", async () => {
    await setShowAllFeatures(true);
    const { paul, priya, lou, dana } = await pipeline();
    const week = await thisWeek(await getDashboard(undefined, NOW), await ownerFeatures(OWNER), NOW);
    expect(week.rows.map((p) => [p.fullName, week.steps.get(p.id)?.[0].kind])).toEqual([
      ["Priya Shah", "deal"],
      ["Lou Lane", "deal"],
      ["Dana Dropped", "deal"],
      ["Paul Reyes", "source_loop"],
    ]);

    const { line, model, deps } = await bound([
      toolCall("whats_due", {}),
      toolCall("get_person", { person_id: shortId(paul.id) }),
      say("Halcyon's term sheet first; then tell Paul how Tidepool is going."),
      new Error("model down"),
    ]);
    await text(deps, "what's waiting on me?");
    await text(deps, "brief");

    // The context every turn starts from: a deal's step stands beside the health that would otherwise misread it.
    expect(contextLine(model.requests[0])).toBe(
      "- 4 people need attention; most urgent: " +
        [
          `Priya Shah [${shortId(priya.id)}] (never; next: Close Halcyon: where is the term sheet?)`,
          `Lou Lane [${shortId(lou.id)}] (never; next: Take Paul's intro to Loom Labs)`,
          `Dana Dropped [${shortId(dana.id)}] (never; next: Tell Dana it's a pass, and why)`,
          `Paul Reyes [${shortId(paul.id)}] (fresh; next: Tell Paul how it's going with Tidepool Energy)`,
        ].join(", "),
    );

    // whats_due: each row names the company, on the person's line or in the step itself.
    const [due, source] = toolResults(model.requests[2]);
    expect(due).toBe(
      [
        "Needs attention (4, most urgent first):",
        `- Priya Shah [${shortId(priya.id)}] · Founder · CEO at Halcyon · never contacted, every 45d · next: Close Halcyon: where is the term sheet?`,
        `- Lou Lane [${shortId(lou.id)}] · Founder · Loom Labs · never contacted, every 45d · next: Take Paul's intro to Loom Labs`,
        `- Dana Dropped [${shortId(dana.id)}] · Founder · Driftwood · never contacted, every 45d · next: Tell Dana it's a pass, and why`,
        `- Paul Reyes [${shortId(paul.id)}] · Deal source · Riverbend Angels · fresh, last contact 2026-09-18, every 30d · next: Tell Paul how it's going with Tidepool Energy · last: Traded notes on seed rounds`,
      ].join("\n"),
    );
    expect(source.split("\n")[3]).toBe("Deals they sent you, latest move first: Loom Labs (New), Tidepool Energy (Diligence)");

    // The brief: each deal step comes with its own reason, so the company and the clock are quoted, not guessed.
    const data = briefData(model.requests[3]);
    expect(data.reachOut.map((p) => [p.name, p.nextStep, p.why])).toEqual([
      ["Priya Shah", "Close Halcyon: where is the term sheet?", "Term sheet out for 4 days."],
      ["Lou Lane", "Take Paul's intro to Loom Labs", "Paul sent you Loom Labs yesterday."],
      ["Dana Dropped", "Tell Dana it's a pass, and why", "You passed on Driftwood 3 days ago; nothing logged with them since."],
    ]);
    expect(data).toMatchObject({ needAttentionTotal: 4, closing: "1 more needs you this week." });
    expect(line.texts().at(-1)).toBe(
      [
        "Good morning. Thursday's brief:",
        "Reach out: Priya Shah (never contacted; next: Close Halcyon: where is the term sheet? Term sheet out for 4 days); " +
          "Lou Lane (never contacted; next: Take Paul's intro to Loom Labs; Paul sent you Loom Labs yesterday); " +
          "Dana Dropped (never contacted; next: Tell Dana it's a pass, and why; You passed on Driftwood 3 days ago; nothing logged with them since). " +
          "1 more needs you this week.",
      ].join("\n"),
    );
  });

  it("logging an intro says what it did: who sent the company, and that its deal started", async () => {
    const paul = await person("Paul Reyes", "Riverbend Angels", ["deal_source"]);
    const lou = await person("Lou Lane", "Loom Labs", ["founder"]);
    const out = await tool("log_interaction", { person_id: shortId(paul.id), type: "intro", summary: "Paul introduced Lou", introduced_person_id: shortId(lou.id) });
    expect(out).toContain("Paul Reyes is now recorded as who sent Loom Labs, and Loom Labs is in the deal flow at New.");

    // A deal already there keeps its stage: only the source is news.
    const tara = await person("Tara Tide", "Tidepool Energy", ["founder"]);
    await atStage(tara.companyId, "diligence", 2);
    const second = await tool("log_interaction", { person_id: shortId(paul.id), type: "intro", summary: "Paul introduced Tara", introduced_person_id: shortId(tara.id) });
    expect(second).toContain("Paul Reyes is now recorded as who sent Tidepool Energy.");
    expect(second).not.toContain("deal flow at New");

    // A second intro to a company that has a source credits nobody, and says nothing of it.
    const leo = await person("Leo Park", "Northstar Ventures", ["co_investor"]);
    const third = await tool("log_interaction", { person_id: shortId(leo.id), type: "intro", summary: "Leo also knows Lou", introduced_person_id: shortId(lou.id) });
    expect(third).not.toContain("who sent");
  });

  it("the brief gives a source step its reason too", async () => {
    await setShowAllFeatures(true);
    const { paul, lou } = await pipeline();
    // The owner took Paul's intro: Loom Labs is now the latest of his deals to move, and Lou's own step can wait.
    await logInteraction({ personId: lou.id, type: "call", summary: "First call", occurredAt: ago(1) });
    await atStage(lou.companyId, "met", 1);

    const { line, deps } = await bound([new Error("model down")]);
    await text(deps, "brief");
    expect(line.texts().at(-1)).toContain(
      "; Paul Reyes (fresh, last 2026-09-18; next: Tell Paul how it's going with Loom Labs; Loom Labs, which they sent you, moved to Met yesterday).",
    );
    expect(line.texts().at(-1)).not.toContain("Lou Lane");
    expect((await dossier(paul.id))[1]).toBe("Next step: Tell Paul how it's going with Loom Labs (Loom Labs, which they sent you, moved to Met yesterday.)");
  });

  it("below the deal-flow level nothing is said about a deal's step", async () => {
    const { priya } = await pipeline();
    const { line, model, deps } = await bound([toolCall("whats_due", {}), say("Three founders to reach."), new Error("model down")]);
    await text(deps, "what's waiting on me?");
    await text(deps, "brief");

    expect(contextLine(model.requests[0])).toContain(`Priya Shah [${shortId(priya.id)}] (never)`);
    expect(contextLine(model.requests[0])).not.toContain("next:");
    expect(toolResults(model.requests[1])[0]).not.toContain("next:");
    expect(briefData(model.requests[2]).reachOut.every((p) => p.nextStep === null && p.why === undefined)).toBe(true);
    expect(line.texts().at(-1)).toMatch(/^Good morning\. Thursday's brief:\nReach out: [^;]+ \(never contacted\); [^;]+ \(never contacted\); [^;]+ \(never contacted\)\.$/);
  });
});
