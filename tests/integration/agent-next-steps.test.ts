import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gatherBriefData } from "@/agent/brief";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentTurns } from "@/db/schema";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson, setLpStage } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { runAsOwner } from "@/server/auth";
import { actAs, resetDb, teardownDb } from "./helpers";
import { THURSDAY_11AM_NY } from "./agent-harness";

/** Spec 0004 §3: the agent gives the same next step as the person page, at the owner's level. */

const OWNER = "owner-agent-steps";
const NY = "America/New_York";
const daysBefore = (n: number) => new Date(THURSDAY_11AM_NY.getTime() - n * 86_400_000);

let n = 0;
async function call(name: string, args: Record<string, unknown>) {
  const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER }).returning({ id: agentTurns.id });
  const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: THURSDAY_11AM_NY, tz: NY };
  return runAsOwner(OWNER, "eval", () => executeToolCall({ id: `ns${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx));
}

/** Priya, a prospective LP at Intro made, last seen 30 days before "now". */
async function priya() {
  const p = await createPerson({ fullName: "Priya Patel", roles: ["prospective_lp"], cadenceDays: 21 });
  await logInteraction({ personId: p.id, type: "meeting", summary: "Coffee", occurredAt: daysBefore(30), notes: "", introducedPersonId: null, followUps: [] });
  await setLpStage(p.id, "intro_made");
  return p.id;
}

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: NY, defaultCadences: {} });
});
afterAll(teardownDb);

describe("the agent's next steps", () => {
  it("get_person leads with the next step and why, worded for the owner's level", async () => {
    const id = await priya();
    let dossier = (await call("get_person", { person_id: shortId(id) })).text.split("\n");
    expect(dossier[1]).toBe("Next step: Reach out (It's been 30 days; you aim for every 21 days.)");

    await setShowAllFeatures(true);
    dossier = (await call("get_person", { person_id: shortId(id) })).text.split("\n");
    expect(dossier[1]).toBe("Next step: Book a first meeting (In your raise at Intro made; last touch 30 days ago. Next milestone: First meeting.)");
  });

  it("whats_due adds the next step only when it says more than 'reach out'", async () => {
    const id = await priya();
    await createPerson({ fullName: "Sam Lee", roles: ["friend"], cadenceDays: 30 });
    let due = (await call("whats_due", {})).text;
    expect(due).not.toContain("next:");

    await setShowAllFeatures(true);
    due = (await call("whats_due", {})).text;
    const priyaLine = due.split("\n").find((l) => l.includes(shortId(id)))!;
    expect(priyaLine).toContain(" · next: Book a first meeting");
    expect(due.split("\n").find((l) => l.includes("Sam Lee"))).toContain(" · next: Make plans to catch up");
  });

  it("the morning brief carries each person's next step for the model to use", async () => {
    await priya();
    await setShowAllFeatures(true);
    const data = await runAsOwner(OWNER, "cron", () => gatherBriefData(OWNER, THURSDAY_11AM_NY, NY));
    expect(data.reachOut.map((p) => [p.name, p.nextStep])).toEqual([["Priya Patel", "Book a first meeting"]]);
  });

  it("the brief follows This week's order, leaving out people whose promise already has its own line", async () => {
    await priya(); // cold: reach out (advance_lp 80 once the raise is unlocked)
    await setShowAllFeatures(true);
    const wes = await createPerson({ fullName: "Wes New", roles: [] }); // no cadence: on This week only for the intro
    const ivy = await createPerson({ fullName: "Ivy Intro", roles: [], cadenceDays: 30 });
    await logInteraction({ personId: ivy.id, type: "intro", summary: "Intro to Wes", occurredAt: daysBefore(1), notes: "", introducedPersonId: wes.id, followUps: [] });
    const dev = await createPerson({ fullName: "Dev Due", roles: [], cadenceDays: 21 });
    await logInteraction({ personId: dev.id, type: "call", summary: "Call", occurredAt: daysBefore(25), notes: "", introducedPersonId: null, followUps: [{ description: "Send the memo", dueAt: daysBefore(2) }] });
    const data = await runAsOwner(OWNER, "cron", () => gatherBriefData(OWNER, THURSDAY_11AM_NY, NY));
    expect(data.reachOut.map((p) => p.name)).toEqual(["Wes New", "Priya Patel"]);
    expect(data.reachOut[0].nextStep).toBe("Follow up on Ivy's intro");
    expect(data.dueToday.map((x) => x.person)).toEqual(["Dev Due"]);
    expect(data.needAttentionTotal).toBe(3);
  });
});
