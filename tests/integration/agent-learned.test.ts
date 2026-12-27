import { gte } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { renderBriefFallback, type BriefData } from "@/agent/brief";
import type { ChatRequest } from "@/agent/llm";
import { createBindingCode } from "@/agent/store";
import { shortId } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentActions, followUps, interactions, people, reminders } from "@/db/schema";
import type { LpStage, Role } from "@/domain/enums";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";
import { FakeLine, makeDeps, say, scriptedModel, text, THURSDAY_11AM_NY, toolCall, toolResults } from "./agent-harness";

/**
 * Spec 0005 §6 and §4 for the iMessage agent: whats_due, the brief and the
 * per-turn context say what This week says (the same people in the same order,
 * how many can wait, what the log has taught), and promise dates are read from
 * the words. The clock is fixed and history is written straight to the
 * database, backdated: the app stamps every save with the present, and neither
 * a freshly edited record nor a freshly saved log is trusted as history.
 */

const OWNER = "owner-learned";
const NY = "America/New_York";
const NOW = THURSDAY_11AM_NY;
const DAY_MS = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

/** Six conversations three weeks apart, then silence since the last one: slipping by their own rhythm. */
const EVERY_THREE_WEEKS = [155, 134, 113, 92, 71, 50];
const ROSA_NOTE = "You two usually talk about every 3 weeks.";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: NY, defaultCadences: {} });
});
afterAll(teardownDb);

/** A person whose record was last edited long before any of the history below; `lp` puts them in the raise at a stage set that many days ago. */
async function person(fullName: string, o: { cadenceDays?: number; roles?: Role[]; lp?: { stage: LpStage; daysAtStage: number } } = {}): Promise<string> {
  const [row] = await getDb()
    .insert(people)
    .values({
      userId: OWNER,
      fullName,
      roles: o.lp ? ["prospective_lp"] : (o.roles ?? []),
      cadenceDays: o.cadenceDays ?? null,
      lpStage: o.lp?.stage ?? null,
      lpStageSince: o.lp ? ago(o.lp.daysAtStage) : null,
      createdAt: ago(400),
      updatedAt: ago(400),
    })
    .returning({ id: people.id });
  return row.id;
}

/** Calls saved on the days they happened. */
async function talked(personId: string, daysBack: number[]): Promise<void> {
  await getDb()
    .insert(interactions)
    .values(daysBack.map((n) => ({ userId: OWNER, personId, type: "call" as const, summary: "Call", occurredAt: ago(n), createdAt: ago(n) })));
}

/**
 * More people than the owner's week holds. Three people talked to every week
 * for six weeks make a usual week of 3 (a focus of 4), and one of them was
 * reached again yesterday, so three places are left. Rosa has no schedule and
 * has gone quiet by her own rhythm; nine founders are due by a 90-day schedule.
 */
async function seedBusyOwner(): Promise<void> {
  for (const name of ["Regular A", "Regular B", "Regular C"]) {
    await talked(await person(name), name === "Regular A" ? [42, 35, 28, 21, 14, 7, 1] : [42, 35, 28, 21, 14, 7]);
  }
  await talked(await person("Rosa Rhythm"), EVERY_THREE_WEEKS);
  for (let n = 1; n <= 9; n++) await talked(await person(`Due ${n}`, { cadenceDays: 90, roles: ["founder"] }), [100]);
}

type Steps = Parameters<typeof scriptedModel>[0];

/** The owner's phone bound to a fake line, with a model that plays `steps`. */
async function bound(steps: Steps, now = NOW) {
  const line = new FakeLine();
  const model = scriptedModel(steps);
  const deps = makeDeps(line, model.llm, now);
  const { code } = await createBindingCode(OWNER, "test", now);
  expect((await text(deps, code)).status).toBe("bound");
  line.sent = [];
  return { line, model, deps };
}

/** This week as the home page loads it, for the same owner and clock. */
const web = async () => thisWeek(await getDashboard(undefined, NOW), await ownerFeatures(OWNER), NOW);
const names = (rows: { fullName: string }[]) => rows.map((p) => p.fullName);

/** The "Needs attention" part of a whats_due answer: its heading, the people it lists, and what follows the list. */
function attention(result: string) {
  const [heading, ...rest] = result.split("\n\n")[0].split("\n");
  const rows = rest.filter((l) => l.startsWith("- "));
  return { heading, rows, people: rows.map((l) => l.slice(2).split(" [")[0]), after: rest.filter((l) => !l.startsWith("- ")) };
}

/** The line of the per-turn context that says who needs attention. */
const contextLine = (req: ChatRequest) => String(req.messages.at(-1)?.content).split("\n").find((l) => / needs? attention/.test(l));
/** People named, in order, in that line. */
const contextPeople = (line: string | undefined) => [...(line ?? "").split("most urgent: ")[1].matchAll(/(?:^|, )([^,[]+) \[[0-9a-f]{8}\]/g)].map((m) => m[1]);
/** The data the brief's model was handed. */
const briefData = (req: ChatRequest) => JSON.parse(String(req.messages[1].content).replace(/^[^\n]*\n/, "")) as BriefData;

describe("the agent lists This week's people (LS-9)", () => {
  it("whats_due, the brief and the context name the web's rows in the web's order, and say who can wait", async () => {
    await seedBusyOwner();
    const week = await web();
    expect(names(week.rows)).toEqual(["Rosa Rhythm", "Due 1", "Due 2"]);
    expect(names(week.later)).toEqual(["Due 3", "Due 4", "Due 5", "Due 6", "Due 7", "Due 8", "Due 9"]);
    expect(week.note).toBe("You usually reach about 3 people a week. Start with these 3; 7 more can wait.");

    const { line, model, deps } = await bound([
      toolCall("whats_due", {}),
      say("Rosa first."),
      toolCall("whats_due", { role: "founder" }),
      say("Nine founders."),
      new Error("model down"),
    ]);
    await text(deps, "who needs me this week?");
    await text(deps, "and just the founders?");
    await text(deps, "brief");

    // The context the model starts from.
    const inContext = contextLine(model.requests[0]);
    expect(inContext).toMatch(/^- 3 people need attention, plus 7 more that can wait; most urgent: /);
    expect(contextPeople(inContext)).toEqual(names(week.rows));

    // whats_due: the focus rows, then one line for the rest, then the header sentence.
    const due = toolResults(model.requests[1])[0];
    expect(attention(due)).toMatchObject({
      heading: "Needs attention (3, most urgent first):",
      people: names(week.rows),
      after: ["7 more can wait: Due 3, Due 4, Due 5, and 4 more.", week.note],
    });
    expect((await getDb().select().from(agentActions)).map((a) => a.summary)).toContain("Checked what's due (3 need attention, 7 can wait)");

    // Asked about one role, it lists everyone with that role and folds nobody.
    const founders = attention(toolResults(model.requests[3])[0]);
    expect(founders.heading).toBe("Needs attention (9, most urgent first):");
    expect(founders.people).toEqual(Array.from({ length: 9 }, (_, i) => `Due ${i + 1}`));
    expect(founders.after).toEqual([]);

    // The brief: what its model is handed, and the template sent when that model is down. All three
    // focus rows are named, so the web's header is true here too and closes the list.
    const data = briefData(model.requests[4]);
    expect(data.reachOut.map((p) => p.name)).toEqual(names(week.rows));
    expect(data).toMatchObject({ needAttentionTotal: 3, closing: week.note });
    expect(data.reachOut.map((p) => p.why)).toEqual([ROSA_NOTE, undefined, undefined]);
    expect(line.texts().at(-1)).toBe(
      "Good morning. Thursday's brief:\nReach out: Rosa Rhythm (no cadence, last 2026-08-05; You two usually talk about every 3 weeks); Due 1 (due, last 2026-06-16); Due 2 (due, last 2026-06-16). You usually reach about 3 people a week. Start with these 3; 7 more can wait.",
    );
  });

  it("the brief names three of a longer list and counts the rest itself, without the web's 'these N'", async () => {
    await seedBusyOwner();
    // Nobody reached yet this week, so the whole of the owner's pace is open: a focus of four.
    await getDb().delete(interactions).where(gte(interactions.occurredAt, ago(2)));
    const week = await web();
    expect(names(week.rows)).toEqual(["Rosa Rhythm", "Due 1", "Due 2", "Due 3"]);
    expect(week.note).toBe("You usually reach about 3 people a week. Start with these 4; 6 more can wait.");

    const { line, model, deps } = await bound([say("Rosa first."), new Error("model down")]);
    await text(deps, "who needs me this week?");
    await text(deps, "brief");

    expect(contextLine(model.requests[0])).toMatch(/^- 4 people need attention, plus 6 more that can wait; most urgent: /);
    const data = briefData(model.requests[1]);
    expect(data.reachOut.map((p) => p.name)).toEqual(["Rosa Rhythm", "Due 1", "Due 2"]);
    expect(data).toMatchObject({ needAttentionTotal: 4, closing: "1 more to start with; 6 can wait." });
    expect(JSON.stringify(data)).not.toContain("these 4");
    expect(line.texts().at(-1)).toBe(
      "Good morning. Thursday's brief:\nReach out: Rosa Rhythm (no cadence, last 2026-08-05; You two usually talk about every 3 weeks); Due 1 (due, last 2026-06-16); Due 2 (due, last 2026-06-16). 1 more to start with; 6 can wait.",
    );
  });

  it("with nothing folded, the brief still says how many it did not name", async () => {
    for (let n = 1; n <= 5; n++) await talked(await person(`Due ${n}`, { cadenceDays: 90, roles: ["founder"] }), [100]);
    expect(await web()).toMatchObject({ later: [], note: null });

    const { line, deps } = await bound([new Error("model down")]);
    await text(deps, "brief");
    expect(line.texts().at(-1)).toBe(
      "Good morning. Thursday's brief:\nReach out: Due 1 (due, last 2026-06-16); Due 2 (due, last 2026-06-16); Due 3 (due, last 2026-06-16). 2 more need you this week.",
    );
  });

  it("a slipping person's line carries the sentence her row shows on the web", async () => {
    const rosa = await person("Rosa Rhythm", { roles: ["friend"] });
    await talked(rosa, EVERY_THREE_WEEKS);
    await setShowAllFeatures(true);
    const week = await web();
    expect(names(week.rows)).toEqual(["Rosa Rhythm"]);
    expect(week.steps.get(rosa)?.[0]).toMatchObject({ kind: "slipping", title: "Make plans to catch up", learnedNote: ROSA_NOTE });

    const { model, deps } = await bound([toolCall("whats_due", {}), toolCall("get_person", { person_id: shortId(rosa) }), say("Make plans with Rosa.")]);
    await text(deps, "who needs me this week?");

    expect(contextLine(model.requests[0])).toBe(`- 1 person needs attention; most urgent: Rosa Rhythm [${shortId(rosa)}] (no_cadence; ${ROSA_NOTE})`);
    const [due, dossier] = toolResults(model.requests[2]);
    expect(attention(due)).toMatchObject({
      rows: [`- Rosa Rhythm [${shortId(rosa)}] · Friend · no cadence, last contact 2026-08-05 · next: Make plans to catch up · last: Call · ${ROSA_NOTE}`],
      after: [],
    });
    // The person's page: the same two steps, and the days the "Use every 3 weeks" button would set.
    expect(dossier.split("\n").slice(1, 3)).toEqual([
      "Next step: Make plans to catch up (It's been 50 days; you two usually talk about every 3 weeks.)",
      "Also: Keep in touch every 3 weeks (No schedule set; you two usually talk about every 3 weeks.) · cadence_days 21",
    ]);
  });

  it("get_person and whats_due give the stage clock's steps as the page words them", async () => {
    // Stuck: at Soft commit for six weeks, though they spoke five days ago. Outrun: a call since "Intro made".
    const sana = await person("Sana Soft", { lp: { stage: "soft_commit", daysAtStage: 42 } });
    await talked(sana, [5]);
    const ines = await person("Ines Intro", { lp: { stage: "intro_made", daysAtStage: 20 } });
    await talked(ines, [12]);
    await setShowAllFeatures(true);
    const week = await web();
    expect(names(week.rows)).toEqual(["Ines Intro", "Sana Soft"]);

    const { model, deps } = await bound([
      toolCall("whats_due", {}),
      toolCall("get_person", { person_id: shortId(sana) }),
      toolCall("get_person", { person_id: shortId(ines) }),
      say("Ines first."),
    ]);
    await text(deps, "where does the raise stand?");

    const [due, stuck, outrun] = toolResults(model.requests[3]);
    expect(attention(due).rows.map((l) => l.split(" · ").find((part) => part.startsWith("next: ")))).toEqual([
      "next: Send the deck and offer data room access",
      "next: Send subscription docs with a closing date",
    ]);
    expect(stuck.split("\n")[1]).toBe("Next step: Send subscription docs with a closing date (At Soft commit for at least 42 days; you last spoke 5 days ago. Next milestone: Committed.)");
    expect(outrun.split("\n")[1]).toBe("Next step: Send the deck and offer data room access (You met or spoke 12 days ago, but the stage still says Intro made.)");
  });

  it("a long first-day list is folded as on the web, and counted in the agent's own words", async () => {
    for (let n = 1; n <= 9; n++) await person(`New ${n}`, { cadenceDays: 30 });
    const week = await web();
    expect(names(week.rows)).toEqual(["New 1", "New 2", "New 3", "New 4", "New 5"]);
    expect(week).toMatchObject({ laterLabel: "4 people you haven't logged anything with yet", note: null });

    const { line, model, deps } = await bound([toolCall("whats_due", {}), say("Start with five."), new Error("model down")]);
    await text(deps, "who needs me this week?");
    await text(deps, "brief");

    const inContext = contextLine(model.requests[0]);
    expect(inContext).toMatch(/^- 5 people need attention, plus 4 more you haven't logged anything with yet; most urgent: /);
    expect(contextPeople(inContext)).toEqual(names(week.rows));
    expect(attention(toolResults(model.requests[1])[0])).toMatchObject({
      heading: "Needs attention (5, most urgent first):",
      people: names(week.rows),
      after: ["4 people you haven't logged anything with yet: New 6, New 7, New 8, and 1 more."],
    });
    // The brief names three of the nine: the other two it leads with and the four folded are six more.
    const data = briefData(model.requests[2]);
    expect(data).toMatchObject({ needAttentionTotal: 5, closing: "Plus 6 more you haven't logged anything with yet." });
    expect(line.texts().at(-1)).toBe(
      "Good morning. Thursday's brief:\nReach out: New 1 (never contacted); New 2 (never contacted); New 3 (never contacted). Plus 6 more you haven't logged anything with yet.",
    );
  });

  it("with nothing learned and nothing folded, the agent's wording is what it was", async () => {
    const priya = await person("Priya Patel", { cadenceDays: 21, roles: ["prospective_lp"] });
    const { line, model, deps } = await bound([toolCall("whats_due", {}), say("Priya."), new Error("model down")]);
    await text(deps, "who needs me this week?");
    await text(deps, "brief");

    expect(contextLine(model.requests[0])).toBe(`- 1 person needs attention; most urgent: Priya Patel [${shortId(priya)}] (never)`);
    expect(toolResults(model.requests[1])[0]).toBe(`Needs attention (1, most urgent first):\n- Priya Patel [${shortId(priya)}] · Prospective LP · never contacted, every 21d`);
    const data = briefData(model.requests[2]);
    expect(data).not.toHaveProperty("closing");
    expect(data.reachOut[0]).not.toHaveProperty("why");
    expect(line.texts().at(-1)).toBe("Good morning. Thursday's brief:\nReach out: Priya Patel (never contacted).");
  });
});

describe("the fallback brief (spec 0005 §6)", () => {
  const rosa = { name: "Rosa Rhythm", id: "a1b2c3d4", health: "no cadence", lastContact: "2026-08-05", lastSummary: "Call", cadenceDays: null, facts: [], nextStep: "Make plans to catch up" };
  const brief: BriefData = { today: "2026-09-24", weekday: "Thursday", reachOut: [rosa], dueToday: [{ text: "Send deck", person: "Priya Patel", overdue: true }], draftsWaiting: 1, needAttentionTotal: 1 };

  it("puts the learned sentence in the person's parentheses and ends the list with its closing line", () => {
    expect(renderBriefFallback({ ...brief, reachOut: [{ ...rosa, why: ROSA_NOTE }], closing: "2 more to start with; 5 can wait." })).toBe(
      "Good morning. Thursday's brief:\nDue: Send deck (Priya Patel, overdue).\nReach out: Rosa Rhythm (no cadence, last 2026-08-05; next: Make plans to catch up; You two usually talk about every 3 weeks). 2 more to start with; 5 can wait.\n1 draft waiting for you to send.",
    );
  });

  it("gives the closing line a line of its own when everyone it leads with is already under Due", () => {
    expect(renderBriefFallback({ ...brief, reachOut: [], closing: "4 more can wait." })).toBe(
      "Good morning. Thursday's brief:\nDue: Send deck (Priya Patel, overdue).\n4 more can wait.\n1 draft waiting for you to send.",
    );
  });

  it("reads as before without them", () => {
    expect(renderBriefFallback(brief)).toBe(
      "Good morning. Thursday's brief:\nDue: Send deck (Priya Patel, overdue).\nReach out: Rosa Rhythm (no cadence, last 2026-08-05; next: Make plans to catch up).\n1 draft waiting for you to send.",
    );
  });
});

describe("promise dates read from the words (spec 0005 §4)", () => {
  const stored = async () => ({
    promises: Object.fromEntries((await getDb().select().from(followUps)).map((f) => [f.description, f.dueAt?.toISOString() ?? null])),
    reminders: Object.fromEntries((await getDb().select().from(reminders)).map((r) => [r.reason, r.dueAt.toISOString()])),
  });

  it("log_interaction dates a promise from its words, says so, and leaves the rest alone", async () => {
    const raj = await person("Raj Mehta");
    const args = {
      person_id: shortId(raj),
      type: "call",
      summary: "Catch-up",
      follow_ups: [{ description: "send the memo Friday" }, { description: "intro him to Leo" }, { description: "share the deck by Friday", due_on: "2026-10-02" }],
    };
    const { model, deps } = await bound([toolCall("log_interaction", args), say("Logged; memo due Friday.")]);
    await text(deps, "Called Raj, I owe him the memo Friday");

    expect(toolResults(model.requests[1])[0]).toBe(
      'Logged call with Raj Mehta on 2026-09-24 with 3 follow-ups. Health is now no cadence. Due dates read from your words: "send the memo Friday" on Fri, Sep 25.',
    );
    // Noon in New York on the Friday the words name; no phrase stays undated; a date that was given is kept.
    expect((await stored()).promises).toEqual({
      "send the memo Friday": "2026-09-25T16:00:00.000Z",
      "intro him to Leo": null,
      "share the deck by Friday": "2026-10-02T16:00:00.000Z",
    });
    // The audit copy is the call as the model made it; the date that was read and stored is in its summary, with the year.
    const audit = await getDb().select().from(agentActions);
    expect(audit.map((a) => a.input)).toEqual([args]);
    expect(audit.map((a) => a.summary)).toEqual(["Logged call with Raj Mehta: Catch-up with 3 follow-ups (due 2026-09-25, read from the words)"]);
  });

  it("a conversation logged late has its promises read from the day it happened", async () => {
    const raj = await person("Raj Mehta");
    // Thursday Sep 24; the call was on Monday Sep 14. "Friday" then was Sep 18, which has passed.
    const args = {
      person_id: shortId(raj),
      type: "call",
      summary: "Catch-up",
      occurred_on: "2026-09-14",
      follow_ups: [{ description: "send the memo by Friday" }, { description: "send the deck by Sep 30" }, { description: "intro him to Leo" }],
    };
    const { model, deps } = await bound([toolCall("log_interaction", args), say("Logged; the memo is already late.")]);
    await text(deps, "Forgot to log: called Raj on the 14th, owe him the memo by Friday and the deck by Sep 30");

    expect(toolResults(model.requests[1])[0]).toBe(
      'Logged call with Raj Mehta on 2026-09-14 with 3 follow-ups. Health is now no cadence. Due dates read from your words: "send the memo by Friday" on Fri, Sep 18; "send the deck by Sep 30" on Wed, Sep 30.',
    );
    expect((await stored()).promises).toEqual({
      "send the memo by Friday": "2026-09-18T16:00:00.000Z",
      "send the deck by Sep 30": "2026-09-30T16:00:00.000Z",
      "intro him to Leo": null,
    });
    expect((await getDb().select().from(agentActions)).map((a) => a.summary)).toEqual([
      "Logged call with Raj Mehta: Catch-up with 3 follow-ups (due 2026-09-18, 2026-09-30, read from the words)",
    ]);
    // The promise that came out already late is what This week leads with.
    const memo = (await getDashboard(undefined, NOW)).followUps.find((f) => f.description === "send the memo by Friday");
    expect(memo?.overdue).toBe(true);
  });

  it("a reference date in the words is not a deadline: the promise stays undated and the reminder keeps its week", async () => {
    const dana = shortId(await person("Dana Lee"));
    const { model, deps } = await bound([
      toolCall("log_interaction", { person_id: dana, type: "call", summary: "Catch-up", follow_ups: [{ description: "Send the Jun 30 financials" }, { description: "Send notes from today's call" }] }),
      toolCall("add_follow_up", { person_id: dana, description: "Reply to her Sep 14 email" }),
      say("Saved."),
    ]);
    await text(deps, "Called Dana, I owe her the Jun 30 financials and notes from today's call; remind me to reply to her Sep 14 email");

    expect(toolResults(model.requests[1])[0]).toBe("Logged call with Dana Lee on 2026-09-24 with 2 follow-ups. Health is now no cadence.");
    expect(toolResults(model.requests[2]).at(-1)).toMatch(/^Follow-up saved \[[0-9a-f]{8}\] for 2026-10-01: Reply to her Sep 14 email\.$/);
    expect(await stored()).toEqual({
      promises: { "Send the Jun 30 financials": null, "Send notes from today's call": null },
      reminders: { "Reply to her Sep 14 email": "2026-10-01T16:00:00.000Z" },
    });
  });

  it("a date that was given is still checked, whatever the words say", async () => {
    const raj = await person("Raj Mehta");
    const { model, deps } = await bound([
      toolCall("log_interaction", { person_id: shortId(raj), type: "call", summary: "Catch-up", follow_ups: [{ description: "send the memo Friday", due_on: "2026-09-01" }] }),
      say("That date is in the past."),
    ]);
    await text(deps, "Called Raj, I owe him the memo");
    expect(toolResults(model.requests[1])[0]).toBe("Follow-up due date 2026-09-01 is in the past (today is 2026-09-24). Check the date math.");
    expect(await getDb().select().from(interactions)).toEqual([]);
  });

  it("add_follow_up uses the given date, else the words, else a week out", async () => {
    const dana = shortId(await person("Dana Lee"));
    const { model, deps } = await bound([
      toolCall("add_follow_up", { person_id: dana, description: "call back tomorrow" }),
      toolCall("add_follow_up", { person_id: dana, description: "Ski trip plan" }),
      toolCall("add_follow_up", { person_id: dana, description: "send photos tomorrow", due_on: "2026-09-30" }),
      say("Three saved."),
    ]);
    await text(deps, "Three things for Dana");

    expect(toolResults(model.requests[3]).map((r) => r.replace(/ \[[0-9a-f]{8}\]/, ""))).toEqual([
      "Follow-up saved for 2026-09-25: call back tomorrow.",
      "Follow-up saved for 2026-10-01: Ski trip plan.",
      "Follow-up saved for 2026-09-30: send photos tomorrow.",
    ]);
    expect((await stored()).reminders).toEqual({
      "call back tomorrow": "2026-09-25T16:00:00.000Z",
      "Ski trip plan": "2026-10-01T16:00:00.000Z",
      "send photos tomorrow": "2026-09-30T16:00:00.000Z",
    });
  });

  it("counts the days in the owner's timezone", async () => {
    // 22:00 on Thursday in New York is already Friday in UTC.
    const lateThursday = new Date("2026-09-25T02:00:00Z");
    const dana = shortId(await person("Dana Lee"));
    const { model, deps } = await bound(
      [
        toolCall("add_follow_up", { person_id: dana, description: "call back tomorrow" }),
        toolCall("log_interaction", { person_id: dana, type: "call", summary: "Quick call", follow_ups: [{ description: "send photos today" }] }),
        say("Saved."),
      ],
      lateThursday,
    );
    await text(deps, "Two things for Dana");

    const [added, logged] = toolResults(model.requests[2]);
    expect(added).toMatch(/for 2026-09-25: call back tomorrow\.$/);
    expect(logged).toMatch(/Due dates read from your words: "send photos today" on Thu, Sep 24\.$/);
    expect(await stored()).toEqual({ promises: { "send photos today": "2026-09-24T16:00:00.000Z" }, reminders: { "call back tomorrow": "2026-09-25T16:00:00.000Z" } });
  });

  it("a promise for today, logged after noon, is not reported overdue until the day has ended", async () => {
    // 15:00 on Thursday in New York; the promise is stored at noon that day, three hours earlier.
    const afternoon = new Date("2026-09-24T19:00:00Z");
    const raj = await person("Raj Mehta");
    const { model, deps } = await bound(
      [
        toolCall("log_interaction", { person_id: shortId(raj), type: "call", summary: "Catch-up", follow_ups: [{ description: "send the memo tonight" }] }),
        toolCall("add_follow_up", { person_id: shortId(raj), description: "call him back today" }),
        toolCall("whats_due", {}),
        say("Memo tonight."),
      ],
      afternoon,
    );
    await text(deps, "Called Raj, I'll send him the memo tonight and call him back today");

    expect(await stored()).toEqual({ promises: { "send the memo tonight": "2026-09-24T16:00:00.000Z" }, reminders: { "call him back today": "2026-09-24T16:00:00.000Z" } });
    const due = toolResults(model.requests[3]).at(-1)!;
    expect(due).toMatch(/- \[[0-9a-f]{8}\] send the memo tonight → Raj Mehta \(due 2026-09-24\)/);
    expect(due).toMatch(/- \[[0-9a-f]{8}\] call him back today → Raj Mehta \(2026-09-24\)/);
    expect(due).not.toContain("overdue");
    // The next morning both are.
    const nextMorning = await getDashboard(undefined, new Date("2026-09-25T12:00:00Z"));
    expect([nextMorning.followUps[0].overdue, nextMorning.reminders[0].overdue]).toEqual([true, true]);
  });
});
