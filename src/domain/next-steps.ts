import { LP_STAGE_LABELS, type DealSourceQuality, type Health, type LpStage, type Role } from "./enums";
import { daysBetween } from "./health";
import type { FeatureFlags } from "./progression";

/**
 * The next-step decision model (spec 0004). A pure function of one contact's
 * state, the date and the owner's unlocked features (spec 0003): every rule
 * that applies proposes a step with a score and a reason; the best is the next
 * step. Data always counts (a promise, reminder, draft or intro exists only
 * if someone saved it), while interpretation follows the level: role wording,
 * the LP playbook and deal-source wording appear as those tools unlock, so the
 * advice starts plain and gets more specific.
 */

export interface ContactSnapshot {
  id: string;
  /** What to call them in a sentence (preferred or first name). */
  name: string;
  health: Health;
  cadenceDays: number | null;
  lastContactAt: Date | null;
  roles: Role[];
  lpStage: LpStage | null;
  dealSourceQuality: DealSourceQuality | null;
  openFollowUps: { id: string; description: string; dueAt: Date | null }[];
  /** Open reminders with their effective due date (snoozes applied). */
  openReminders: { id: string; reason: string; dueAt: Date }[];
  pendingDrafts: number;
  /** The latest intro to this person: who made it and when. */
  introducedBy: { name: string; at: Date } | null;
  /** Intros this person made: to whom, when, and when the owner first met that person afterwards. */
  introsGiven: { toName: string; at: Date; metAt: Date | null }[];
}

export type NextStepKind =
  | "keep_promise"
  | "reminder"
  | "send_draft"
  | "meet_intro"
  | "advance_lp"
  | "first_contact"
  | "close_intro_loop"
  | "reach_out"
  | "promise_soon"
  | "open_promise"
  | "raise_next"
  | "set_cadence"
  | "all_good";

export interface NextStep {
  kind: NextStepKind;
  /** The action, in a few words. */
  title: string;
  /** Why this, now. */
  why: string;
  urgency: "now" | "soon" | "later";
  score: number;
  /** True when the wording is the plain default (nothing specific to say). */
  generic?: boolean;
  followUpId?: string;
  reminderId?: string;
  /** advance_lp / raise_next: the stage this step aims for. */
  nextStage?: LpStage;
  /** all_good: roughly when the next touch is due. */
  dueBy?: Date;
}

export const ACTIVE_LP_STAGES: LpStage[] = ["identified", "intro_made", "first_meeting", "data_room", "soft_commit"];
/** An active LP untouched this long needs the raise moved forward, whatever the cadence says. */
export const LP_MOMENTUM_DAYS = 10;
/** Intros older than this no longer drive a step. */
export const INTRO_WINDOW_DAYS = 60;

export const LP_PLAYBOOK: Record<LpStage, { step: string; next: LpStage | null }> = {
  identified: { step: "Find a warm intro, or reach out directly", next: "intro_made" },
  intro_made: { step: "Book a first meeting", next: "first_meeting" },
  first_meeting: { step: "Send the deck and offer data room access", next: "data_room" },
  data_room: { step: "Answer diligence questions and ask where they land", next: "soft_commit" },
  soft_commit: { step: "Send subscription docs and confirm the amount", next: "committed" },
  committed: { step: "Share a portfolio update", next: null },
  passed: { step: "Send a light update and ask who else might be a fit", next: null },
};

/** The most fund-relevant role decides the wording. */
const ROLE_PRIORITY: Role[] = ["committed_lp", "prospective_lp", "co_investor", "deal_source", "founder", "mentor", "family", "friend", "service_provider", "other"];

const ROLE_WORDING: Partial<Record<Role, { reachOut: string; first: string }>> = {
  committed_lp: { reachOut: "Share a portfolio update", first: "Welcome them and share what's next" },
  prospective_lp: { reachOut: "Share a fund update", first: "Introduce yourself and the fund" },
  co_investor: { reachOut: "Compare notes on a deal you're looking at", first: "Compare theses over a call" },
  deal_source: { reachOut: "Ask what they're seeing", first: "Tell them what you invest in" },
  founder: { reachOut: "Ask how it's going and offer one way to help", first: "Learn what they're building" },
  mentor: { reachOut: "Send an update and ask for advice", first: "Introduce yourself and ask for 20 minutes" },
  family: { reachOut: "Call or make plans", first: "Call" },
  friend: { reachOut: "Make plans to catch up", first: "Make plans to catch up" },
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function ago(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function dueText(due: Date, now: Date): string {
  const days = daysBetween(due, now);
  if (days > 0) return `it was due ${ago(days)}`;
  const ahead = daysBetween(now, due);
  return ahead <= 0 ? "it's due today" : ahead === 1 ? "it's due tomorrow" : `it's due in ${plural(ahead, "day")}`;
}

function topRole(roles: Role[]): Role | null {
  return ROLE_PRIORITY.find((r) => roles.includes(r)) ?? null;
}

/** Reach-out wording for this contact, given what's unlocked. Null means the plain default. */
function tailoredReachOut(c: ContactSnapshot, f: FeatureFlags): string | null {
  if (f.lpPipeline && c.lpStage && (c.roles.includes("prospective_lp") || c.roles.includes("committed_lp"))) return LP_PLAYBOOK[c.lpStage].step;
  if (!f.roles) return null;
  const role = topRole(c.roles);
  if (!role) return null;
  if (role === "deal_source" && f.dealSources) {
    if (c.dealSourceQuality === "low") return "Light check-in";
    if (!c.dealSourceQuality || c.dealSourceQuality === "unknown") return "Ask what they're seeing, then rate them as a source";
  }
  return ROLE_WORDING[role]?.reachOut ?? null;
}

function tailoredFirstContact(c: ContactSnapshot, f: FeatureFlags): string | null {
  if (!f.roles) return null;
  const role = topRole(c.roles);
  return (role && ROLE_WORDING[role]?.first) || null;
}

/** Every step that applies to `c`, best first. */
export function nextSteps(c: ContactSnapshot, now: Date, f: FeatureFlags): NextStep[] {
  const steps: NextStep[] = [];
  const since = c.lastContactAt ? daysBetween(c.lastContactAt, now) : null;

  for (const fu of c.openFollowUps) {
    if (!fu.dueAt) {
      steps.push({ kind: "open_promise", title: fu.description, why: "You promised this, with no date set.", urgency: "later", score: 30, followUpId: fu.id });
      continue;
    }
    const overdue = daysBetween(fu.dueAt, now);
    if (fu.dueAt < now && overdue >= 1) {
      steps.push({ kind: "keep_promise", title: fu.description, why: `You promised this; ${dueText(fu.dueAt, now)}.`, urgency: "now", score: 100 + Math.min(overdue, 30), followUpId: fu.id });
    } else if (daysBetween(now, fu.dueAt) <= 7) {
      steps.push({ kind: "promise_soon", title: fu.description, why: `You promised this; ${dueText(fu.dueAt, now)}.`, urgency: "soon", score: 35, followUpId: fu.id });
    }
  }

  for (const r of c.openReminders) {
    if (r.dueAt > now) continue;
    const overdue = Math.max(0, daysBetween(r.dueAt, now));
    steps.push({ kind: "reminder", title: r.reason, why: overdue ? `Your reminder was due ${ago(overdue)}.` : "Your reminder for today.", urgency: "now", score: 95 + Math.min(overdue, 30), reminderId: r.id });
  }

  if (c.pendingDrafts > 0) {
    steps.push({
      kind: "send_draft",
      title: c.pendingDrafts === 1 ? "Send the draft that's waiting" : `Send the ${c.pendingDrafts} drafts that are waiting`,
      why: `Your assistant drafted it; reply 👍 on iMessage once it's sent.`,
      urgency: "now",
      score: 85,
    });
  }

  let introPending = false;
  if (c.introducedBy) {
    const age = daysBetween(c.introducedBy.at, now);
    const metSince = c.lastContactAt != null && c.lastContactAt >= c.introducedBy.at;
    if (age <= INTRO_WINDOW_DAYS && !metSince) {
      introPending = true;
      steps.push({
        kind: "meet_intro",
        title: `Follow up on ${c.introducedBy.name}'s intro`,
        why: `${c.introducedBy.name} introduced you ${ago(age)} and you haven't connected yet.`,
        urgency: "now",
        score: 80 + Math.min(Math.max(age, 0), 14),
      });
    }
  }

  const activeLp = f.lpPipeline && c.lpStage != null && ACTIVE_LP_STAGES.includes(c.lpStage) && c.roles.includes("prospective_lp");
  let raiseStepAdded = false;
  if (activeLp && c.lpStage) {
    const play = LP_PLAYBOOK[c.lpStage];
    const stage = LP_STAGE_LABELS[c.lpStage];
    const aim = play.next ? ` Next milestone: ${LP_STAGE_LABELS[play.next]}.` : "";
    if (since == null || since >= LP_MOMENTUM_DAYS) {
      raiseStepAdded = true;
      steps.push({
        kind: "advance_lp",
        title: play.step,
        why: `In your raise at ${stage}; ${since == null ? "no touch yet" : `last touch ${ago(since)}`}.${aim}`,
        urgency: "now",
        score: 70 + (c.health === "cold" ? 10 : 0),
        nextStage: play.next ?? undefined,
      });
    } else {
      steps.push({ kind: "raise_next", title: play.step, why: `In your raise at ${stage}; you were in touch ${ago(since)}.${aim}`, urgency: "later", score: 20, nextStage: play.next ?? undefined });
    }
  }

  if (c.health === "never" && !introPending && !raiseStepAdded) {
    const t = tailoredFirstContact(c, f);
    steps.push({ kind: "first_contact", title: t ?? "Reach out for the first time", why: `You added ${c.name} but haven't been in touch yet.`, urgency: "soon", score: 60, generic: !t });
  }

  for (const intro of c.introsGiven) {
    if (!intro.metAt || daysBetween(intro.metAt, now) > INTRO_WINDOW_DAYS) continue;
    if (c.lastContactAt && c.lastContactAt >= intro.metAt) continue;
    steps.push({
      kind: "close_intro_loop",
      title: `Thank ${c.name} and say how it went with ${intro.toName}`,
      why: `${c.name} introduced you to ${intro.toName}, and you've since met.`,
      urgency: "soon",
      score: 55,
    });
    break;
  }

  if ((c.health === "cold" || c.health === "due") && !raiseStepAdded && since != null && c.cadenceDays) {
    const t = tailoredReachOut(c, f);
    const over = since / c.cadenceDays - 1;
    steps.push({
      kind: "reach_out",
      title: t ?? "Reach out",
      why: `It's been ${plural(since, "day")}; you aim for every ${c.cadenceDays}.`,
      urgency: c.health === "cold" ? "now" : "soon",
      score: c.health === "cold" ? 50 + Math.min(Math.round(over * 10), 20) : 40,
      generic: !t,
    });
  }

  if (c.health === "no_cadence") {
    steps.push({ kind: "set_cadence", title: "Decide how often to keep in touch", why: "With no schedule, they won't come up on This week.", urgency: "later", score: 5 });
  }

  if ((c.health === "fresh" || c.health === "warm") && c.lastContactAt && c.cadenceDays) {
    const dueBy = new Date(c.lastContactAt.getTime() + c.cadenceDays * 86_400_000);
    steps.push({
      kind: "all_good",
      title: "Nothing needed right now",
      why: `You were in touch ${ago(since ?? 0)}; next touch around ${dueBy.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}.`,
      urgency: "later",
      score: 0,
      dueBy,
    });
  }

  return steps.sort((a, b) => b.score - a.score);
}

/** The next step and up to `also` more. */
export function topSteps(c: ContactSnapshot, now: Date, f: FeatureFlags, also = 2): { next: NextStep | null; more: NextStep[] } {
  const all = nextSteps(c, now, f);
  return { next: all[0] ?? null, more: all.slice(1, 1 + also).filter((s) => s.kind !== "all_good") };
}
