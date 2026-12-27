import { HEALTH_LABELS } from "@/domain/enums";
import type { NextStepKind } from "@/domain/next-steps";
import { inWindow, localDate, localMinutes, parseHM, weekdayName, zonedParts } from "@/lib/time";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek, type ThisWeek } from "@/server/queries/next-steps";
import type { PersonRow } from "@/server/queries/people";
import { ownerFeatures } from "@/server/queries/progress";
import type { ChatRequest, ChatResult } from "./llm";
import { isCompanyStep } from "./read-tools";
import type { AgentPrefs } from "./store";
import { stripReasoning } from "./text";
import { shortId } from "./tools";
import { and, eq, isNull, desc, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memoryFacts, pendingActions } from "@/db/schema";

/** How long after the brief time a late cron tick may still send it. */
export const BRIEF_WINDOW_MINUTES = 150;

export type BriefSkipReason =
  | "weekend"
  | "not_time_yet"
  | "window_passed"
  | "stopped"
  | "paused"
  | "quiet_hours"
  | "daily_limit"
  | "already_sent"
  | "nothing_due";

/** Pure schedule check for the weekday morning brief (HA-8). */
export function briefScheduleCheck(prefs: AgentPrefs, now: Date, sentToday: number): BriefSkipReason | null {
  const { weekday } = zonedParts(now, prefs.timezone);
  if (weekday === 0 || weekday === 6) return "weekend";
  const start = parseHM(prefs.briefTime) ?? 7 * 60 + 30;
  const minutes = localMinutes(now, prefs.timezone);
  if (minutes < start) return "not_time_yet";
  if (minutes >= start + BRIEF_WINDOW_MINUTES) return "window_passed";
  if (!prefs.proactiveEnabled) return "stopped";
  if (prefs.pausedUntil && prefs.pausedUntil > now) return "paused";
  const qs = parseHM(prefs.quietStart);
  const qe = parseHM(prefs.quietEnd);
  if (qs !== null && qe !== null && inWindow(minutes, qs, qe)) return "quiet_hours";
  if (sentToday >= prefs.dailyUnpromptedLimit) return "daily_limit";
  return null;
}

export interface BriefData {
  today: string;
  weekday: string;
  reachOut: {
    name: string;
    id: string;
    health: string;
    lastContact: string | null;
    lastSummary: string | null;
    cadenceDays: number | null;
    facts: string[];
    /** The next-step model's suggestion (spec 0004), when it says more than "reach out". */
    nextStep: string | null;
    /** The step's own reason, when it has one to quote: what the log has taught about the two of them (spec 0005), or what a deal is waiting on (spec 0007). */
    why?: string;
  }[];
  dueToday: { text: string; person: string; overdue: boolean }[];
  draftsWaiting: number;
  /** People This week leads with. At most three are named in `reachOut`; `closing` counts the rest. */
  needAttentionTotal: number;
  /** The last word on the list: who else leads the week without being named here, and who can wait. */
  closing?: string;
}

/** Steps the brief already lists on their own lines: due promises and reminders, waiting drafts. */
const OWN_LINE = new Set<NextStepKind>(["keep_promise", "reminder", "send_draft"]);
/** The brief names this many people; the rest of This week is counted. */
const MAX_NAMED = 3;

const need = (n: number) => `${n} more ${n === 1 ? "needs" : "need"} you this week`;

/**
 * The brief's own closing line. This week's header ("Start with these 5; 3
 * more can wait.") points at rows the owner can see; here it is quoted only
 * when everyone it counts has a line above. Otherwise the line is built from
 * counts: `unnamed` leads the week without being named, and the rest can wait.
 */
function closingLine(week: ThisWeek, unnamed: PersonRow[]): string | undefined {
  const more = unnamed.length;
  const wait = week.later.length;
  if (wait === 0) return more ? `${need(more)}.` : undefined;
  // The Deals page lists every deal step that is urgent now as waiting on the owner, so the brief says when some were folded.
  const folded = week.later.filter((p) => {
    const s = week.steps.get(p.id)?.[0];
    return s?.kind === "deal" && s.urgency === "now";
  }).length;
  const deals = folded ? ` ${folded} of those ${folded === 1 ? "is a deal" : "are deals"} waiting on you.` : "";
  if (week.note) return (more ? `${more} more to start with; ${wait} can wait.` : week.note) + deals;
  // A long first-day list: everyone folded has nothing logged, and so may some of those not named.
  const fresh = unnamed.filter((p) => p.lastInteractionAt == null).length;
  const untouched = `${fresh + wait} more you haven't logged anything with yet.`;
  return (more > fresh ? `${need(more - fresh)}, plus ${untouched}` : `Plus ${untouched}`) + deals;
}

export async function gatherBriefData(userId: string, now: Date, tz: string): Promise<BriefData> {
  const d = await getDashboard(undefined, now);
  const today = localDate(now, tz);
  // This week's people in This week's order, minus anyone whose next step is already a line of its own.
  const week = await thisWeek(d, await ownerFeatures(userId), now);
  const open = week.rows.filter((p) => !OWN_LINE.has(week.steps.get(p.id)?.[0]?.kind as NextStepKind));
  const reach = open.slice(0, MAX_NAMED);
  const facts = reach.length
    ? await getDb()
        .select({ personId: memoryFacts.personId, fact: memoryFacts.fact })
        .from(memoryFacts)
        .where(and(eq(memoryFacts.userId, userId), inArray(memoryFacts.personId, reach.map((p) => p.id)), isNull(memoryFacts.validTo)))
        .orderBy(desc(memoryFacts.createdAt))
    : [];
  const drafts = await getDb()
    .select({ id: pendingActions.id })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.status, "pending")));
  const top = (id: string) => week.steps.get(id)?.[0];
  const nextFor = (id: string) => {
    const s = top(id);
    return s && !s.generic && s.kind !== "all_good" ? s.title : null;
  };
  return {
    today,
    weekday: weekdayName(now, tz),
    reachOut: reach.map((p) => ({
      name: p.fullName,
      id: shortId(p.id),
      health: HEALTH_LABELS[p.health].toLowerCase(),
      lastContact: p.lastInteractionAt ? localDate(p.lastInteractionAt, tz) : null,
      lastSummary: p.lastSummary,
      cadenceDays: p.cadenceDays,
      facts: facts.filter((f) => f.personId === p.id).slice(0, 2).map((f) => f.fact),
      nextStep: nextFor(p.id),
      // A deal's reason names the company and quotes its clock, so nobody has to guess why now from health.
      why: isCompanyStep(top(p.id)) ? top(p.id)?.why : top(p.id)?.learnedNote,
    })),
    dueToday: [
      // Undated follow-ups aren't "due today"; they surface through the dashboard instead.
      ...d.followUps
        .filter((f) => f.dueAt && localDate(f.dueAt, tz) <= today)
        .map((f) => ({ text: f.description, person: f.personName, overdue: f.overdue })),
      ...d.reminders.filter((r) => localDate(r.dueAt, tz) <= today).map((r) => ({ text: r.reason, person: r.personName, overdue: r.overdue })),
    ].slice(0, 6),
    draftsWaiting: drafts.length,
    needAttentionTotal: week.rows.length,
    // Left out when there is nobody else to count, so the model is handed no empty field.
    closing: closingLine(week, open.slice(MAX_NAMED)),
  };
}

export function briefIsEmpty(d: BriefData): boolean {
  return d.reachOut.length === 0 && d.dueToday.length === 0 && d.draftsWaiting === 0;
}

/** Plain template used when the model is unavailable. */
export function renderBriefFallback(d: BriefData): string {
  const lines = [`Good morning. ${d.weekday}'s brief:`];
  if (d.dueToday.length) {
    lines.push(`Due: ${d.dueToday.map((x) => `${x.text} (${x.person}${x.overdue ? ", overdue" : ""})`).join("; ")}.`);
  }
  const person = (p: BriefData["reachOut"][number]) => {
    const parts = [p.lastContact ? `${p.health}, last ${p.lastContact}` : "never contacted"];
    if (p.nextStep) parts.push(`next: ${p.nextStep}`);
    // The reason sits inside the person's parentheses, so it gives up its own full stop.
    if (p.why) parts.push(p.why.replace(/\.$/, ""));
    // A step that asks a question ("Close Halcyon: where is the term sheet?") keeps its own mark.
    return `${p.name} (${parts.join("; ").replace(/\?; /g, "? ")})`;
  };
  const reachOut = d.reachOut.length ? `Reach out: ${d.reachOut.map(person).join("; ")}.` : null;
  if (reachOut || d.closing) lines.push([reachOut, d.closing].filter(Boolean).join(" "));
  if (d.draftsWaiting) lines.push(`${d.draftsWaiting} draft${d.draftsWaiting > 1 ? "s" : ""} waiting for you to send.`);
  if (lines.length === 1) lines.push("Nothing urgent today.");
  return lines.join("\n");
}

const BRIEF_SYSTEM = `You write a venture investor's morning brief, delivered by iMessage. Use only the data given. Plain text, no markdown, at most 8 short lines:
1. One line on what's due today (promises first, overdue flagged).
2. For each person in reachOut: name, a few words on why now (use nextStep when given: it is the suggested next step, and for a deal it names the company), and a one-sentence opener the owner could send, grounded in the last conversation or facts. When the step is a decision or a move on a deal and not a message, say the step and skip the opener. Never invent details.
3. If drafts are waiting, one line saying so.
When given, use why (the reason for that person) and closing (who else needs the owner this week, and how many can wait) as written, and add nothing to them.
End with: Reply "brief" anytime, or tell me who you talked to.`;

/** Compose the brief, falling back to the template if the model fails. */
export async function composeBrief(
  llm: (req: ChatRequest) => Promise<ChatResult>,
  d: BriefData,
  timeoutMs = 45_000,
): Promise<{ text: string; usedModel: boolean }> {
  try {
    const res = await llm({
      messages: [
        { role: "system", content: BRIEF_SYSTEM },
        { role: "user", content: `Data for ${d.weekday}, ${d.today}:\n${JSON.stringify(d, null, 1)}` },
      ],
      temperature: 0.4,
      maxTokens: 700,
      timeoutMs,
    });
    const text = typeof res.message.content === "string" ? stripReasoning(res.message.content) : "";
    if (text.length >= 20 && res.finishReason !== "length") return { text, usedModel: true };
  } catch (err) {
    console.error("[agent] brief composition failed; using template", err);
  }
  return { text: renderBriefFallback(d), usedModel: false };
}
