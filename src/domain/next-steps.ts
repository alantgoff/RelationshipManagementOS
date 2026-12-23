import { safeTimeZone } from "@/lib/time";
import { calendarDaysBetween, dayAfter, shortDay } from "./calendar-days";
import { dealSteps, sourceLoopSteps, type DealSnapshot, type SourcedDeal } from "./deal-steps";
import { LP_STAGE_LABELS, type DealSourceQuality, type DealStage, type Health, type LpStage, type Role } from "./enums";
import type { Learned } from "./history";
import { hasPlan, rhythmSteps, suggestedSchedule, trustedRhythm } from "./learned-steps";
import { stageDays, stallLevel, UNSTICK } from "./lp-clock";
import { ago, every, gap, plural } from "./phrases";
import type { FeatureFlags } from "./progression";

// Callers that prepare snapshots count days exactly as the model does.
export { calendarDaysBetween };

/**
 * The next-step decision model (spec 0004). A pure function of one contact's
 * state, the moment, the owner's timezone and unlocked features (spec 0003):
 * every rule that applies proposes a step with a score and a reason; the best
 * is the next step. Days are calendar days in the owner's timezone.
 *
 * Data always counts (a promise, reminder, draft or intro exists only if
 * someone saved it); interpretation follows the level: role wording, the LP
 * playbook and deal-source wording appear as those tools unlock.
 *
 * What the owner's log has taught (spec 0005) refines it: the rhythm rules are
 * in learned-steps.ts and the LP stage clock in lp-clock.ts. A snapshot without
 * `learned`, `lpStageSince` and `madeAt` gets spec 0004's output exactly.
 *
 * Deals (spec 0007) add their own steps from deal-steps.ts; a snapshot without
 * `deal` and `sourced` is untouched by them.
 */

export interface ContactSnapshot {
  id: string;
  /** What to call them in a sentence (preferred name, or first name without honorifics). */
  name: string;
  health: Health;
  cadenceDays: number | null;
  lastContactAt: Date | null;
  /** Last contact that wasn't an intro they made (an intro isn't reporting back to them). */
  lastNonIntroContactAt: Date | null;
  roles: Role[];
  lpStage: LpStage | null;
  dealSourceQuality: DealSourceQuality | null;
  /** Open promises. `madeAt` is the date of the conversation each was made in. */
  openFollowUps: { id: string; description: string; dueAt: Date | null; madeAt?: Date | null }[];
  /** Open reminders with their effective due date (snoozes applied). */
  openReminders: { id: string; reason: string; dueAt: Date }[];
  pendingDrafts: number;
  /** The latest intro to this person: who made it and when. */
  introducedBy: { name: string; at: Date } | null;
  /** Intros this person made: to whom, when, and when the owner first met that person around or after it. */
  introsGiven: { toName: string; at: Date; metAt: Date | null }[];
  /** What the log has taught about this relationship (spec 0005). Absent: spec 0004's output exactly. */
  learned?: Learned | null;
  /** When the LP stage last changed to its current value; a lower bound for stages set before spec 0005. */
  lpStageSince?: Date | null;
  /** The deal at their company, when they are its lead contact (spec 0007). */
  deal?: DealSnapshot | null;
  /** Deals this person sent the owner (spec 0007). */
  sourced?: SourcedDeal[];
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
  | "slipping"
  | "promise_soon"
  | "open_promise"
  | "raise_next"
  | "set_cadence"
  | "fit_cadence"
  | "deal"
  | "source_loop"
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
  /** advance_lp / raise_next / meet_intro: the stage this step aims for. */
  nextStage?: LpStage;
  /** all_good: the calendar day (YYYY-MM-DD, owner's timezone) the next touch is due. */
  dueOn?: string;
  /** The reason cites what the log has taught (spec 0005). */
  learned?: boolean;
  /** The one learned sentence a list row shows ("You two usually talk about every 6 weeks."). */
  learnedNote?: string;
  /** set_cadence / fit_cadence: the schedule one tap would set. */
  suggestedCadence?: { days: number; label: string };
  /** Leads for someone who is also slipping by their own rhythm, so they still belong on This week. */
  slipping?: boolean;
  /** deal / source_loop: the company the step is about. */
  companyId?: string;
  company?: string;
  /** deal: the stage one tap would move the deal to ("Move Acme to Met"). */
  dealStageTo?: DealStage;
  /** deal: what the card offers beside logging: "told" (one tap: the founder already knows) or "open" (the choice is made on the company's deal). */
  dealOffer?: "told" | "open";
}

/** True of a person's top step when they are slipping by their rhythm, whichever step leads. */
export const isSlipping = (s: NextStep): boolean => s.kind === "slipping" || s.slipping === true;

export const ACTIVE_LP_STAGES: LpStage[] = ["identified", "intro_made", "first_meeting", "data_room", "soft_commit"];
/** An active LP untouched this long needs the raise moved forward, whatever the cadence says. */
export const LP_MOMENTUM_DAYS = 10;
/** A fresh intro drives "follow up" for this long; a meeting within this long of it drives "close the loop". */
export const INTRO_WINDOW_DAYS = 60;
/** Intros older than this are not loaded or considered at all. */
export const INTRO_LOOKBACK_DAYS = 120;
/** A touch this many days before an intro was logged still counts as meeting them (intros are often logged late). */
export const INTRO_GRACE_DAYS = 3;
/** After this long, an unanswered intro needs an apology too. */
const INTRO_STALE_DAYS = 21;
/** A promise with no date comes up by itself once it is this old, until it is too old to still be expected. */
const UNDATED_PROMISE_DAYS = { from: 7, to: 60 };

export const LP_PLAYBOOK: Record<LpStage, { step: string; next: LpStage | null }> = {
  identified: { step: "Find a warm intro, or reach out directly", next: "intro_made" },
  intro_made: { step: "Book a first meeting", next: "first_meeting" },
  first_meeting: { step: "Send the deck and offer data room access", next: "data_room" },
  data_room: { step: "Answer diligence questions and ask where they land", next: "soft_commit" },
  soft_commit: { step: "Send subscription docs and confirm the amount", next: "committed" },
  committed: { step: "Share a portfolio update", next: null },
  passed: { step: "Send a light update and ask who else might be a fit", next: null },
};

/** The most fund-relevant role decides the wording, except where a personal tie makes it absurd. */
const ROLE_PRIORITY: Role[] = ["committed_lp", "prospective_lp", "co_investor", "deal_source", "founder", "operator", "corporate", "mentor", "family", "friend", "service_provider", "other"];

const ROLE_WORDING: Partial<Record<Role, { reachOut: string; first: string }>> = {
  committed_lp: { reachOut: "Share a portfolio update", first: "Share a portfolio update" },
  prospective_lp: { reachOut: "Share a fund update", first: "Introduce yourself and the fund" },
  co_investor: { reachOut: "Compare notes on a deal you're looking at", first: "Compare theses over a call" },
  deal_source: { reachOut: "Ask what they're seeing", first: "Tell them what you invest in" },
  founder: { reachOut: "Ask how it's going and offer one way to help", first: "Learn what they're building" },
  operator: { reachOut: "Ask what they're working on and who's great", first: "Learn what they do best and what they'd want next" },
  corporate: { reachOut: "Ask what they're buying and building", first: "Learn what they need from startups" },
  // Nothing logged doesn't mean never met: these assume a relationship already exists.
  mentor: { reachOut: "Send an update and ask for advice", first: "Send an update and ask for advice" },
  family: { reachOut: "Call or make plans", first: "Call or make plans" },
  friend: { reachOut: "Make plans to catch up", first: "Make plans to catch up" },
};

const isPersonal = (roles: Role[]) => roles.includes("family") || roles.includes("friend");
const isLp = (c: ContactSnapshot) => c.roles.includes("prospective_lp") || c.roles.includes("committed_lp");

/** "it was due yesterday", "it's due today", "it's due tomorrow", "it's due in 3 days" */
function dueText(dayDelta: number): string {
  if (dayDelta < 0) return `it was due ${ago(-dayDelta)}`;
  if (dayDelta === 0) return "it's due today";
  if (dayDelta === 1) return "it's due tomorrow";
  return `it's due in ${plural(dayDelta, "day")}`;
}

/** "send the memo" → "Send the memo"; a first word with capitals of its own ("iMessage", "eBay") stays as saved. */
const capitalize = (s: string) => s.replace(/^[a-z](?=[^A-Z\s]*(\s|$))/, (m) => m.toUpperCase());

function topRole(roles: Role[]): Role | null {
  return ROLE_PRIORITY.find((r) => roles.includes(r)) ?? null;
}

const PERSONAL_PITCH = "Tell them about the fund and ask if they'd like to hear more";

/** Wording from the LP playbook, softened for family and friends at the cold-outreach stage. */
function lpStep(c: ContactSnapshot, stage: LpStage): string {
  if (stage === "identified" && isPersonal(c.roles)) return PERSONAL_PITCH;
  return LP_PLAYBOOK[stage].step;
}

/** Wording for a stage that has sat too long; family and friends at the cold-outreach stage keep the personal pitch. */
function unstickStep(c: ContactSnapshot, stage: LpStage): string {
  const personal = stage === "identified" && isPersonal(c.roles);
  return (!personal && UNSTICK[stage]) || lpStep(c, stage);
}

/** Reach-out wording for this contact, given what's unlocked. Null means the plain default. */
function tailoredReachOut(c: ContactSnapshot, f: FeatureFlags): string | null {
  if (f.lpPipeline && c.lpStage && isLp(c)) return lpStep(c, c.lpStage);
  if (!f.roles) return null;
  const role = topRole(c.roles);
  if (!role) return null;
  if (role === "deal_source" && f.dealSources) {
    if (c.dealSourceQuality === "low") return "Light check-in: ask what they're seeing";
    if (!c.dealSourceQuality || c.dealSourceQuality === "unknown") return "Ask what they're seeing, then rate them as a source";
  }
  return ROLE_WORDING[role]?.reachOut ?? null;
}

function tailoredFirstContact(c: ContactSnapshot, f: FeatureFlags): string | null {
  if (f.lpPipeline && c.lpStage && isLp(c) && (c.lpStage === "passed" || c.lpStage === "committed")) return lpStep(c, c.lpStage);
  if (!f.roles) return null;
  const role = topRole(c.roles);
  // The most fund-relevant role wins; family and friends just aren't told to introduce themselves.
  if (role === "prospective_lp" && isPersonal(c.roles)) return PERSONAL_PITCH;
  return (role && ROLE_WORDING[role]?.first) || null;
}

const URGENCY_RANK: Record<NextStep["urgency"], number> = { now: 2, soon: 1, later: 0 };
const moreUrgent = (a: NextStep["urgency"], b: NextStep["urgency"]) => (URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b);

/** Every step that applies to `c`, best first. */
export function nextSteps(c: ContactSnapshot, now: Date, f: FeatureFlags, timeZone = "UTC"): NextStep[] {
  const tz = safeTimeZone(timeZone);
  const days = (from: Date, to: Date = now) => calendarDaysBetween(from, to, tz);
  const steps: NextStep[] = [];
  const since = c.lastContactAt ? days(c.lastContactAt) : null;

  // Promises: anything due before today is overdue, and overdue promises always lead (NS-1).
  for (const fu of c.openFollowUps) {
    const title = capitalize(fu.description);
    if (!fu.dueAt) {
      const age = fu.madeAt ? days(fu.madeAt) : null;
      if (age != null && age >= UNDATED_PROMISE_DAYS.from && age <= UNDATED_PROMISE_DAYS.to) {
        steps.push({ kind: "open_promise", title, why: `You promised this ${age} days ago, with no date set.`, urgency: "soon", score: 60, followUpId: fu.id });
      } else {
        steps.push({ kind: "open_promise", title, why: "You promised this, with no date set.", urgency: "later", score: 30, followUpId: fu.id });
      }
      continue;
    }
    const delta = days(now, fu.dueAt);
    const why = `You promised this; ${dueText(delta)}.`;
    if (delta < 0) steps.push({ kind: "keep_promise", title, why, urgency: "now", score: 100 + Math.min(-delta, 30), followUpId: fu.id });
    else if (delta === 0) steps.push({ kind: "keep_promise", title, why, urgency: "now", score: 97, followUpId: fu.id });
    else if (delta === 1) steps.push({ kind: "promise_soon", title, why, urgency: "soon", score: 65, followUpId: fu.id });
    else if (delta <= 7) steps.push({ kind: "promise_soon", title, why, urgency: "soon", score: 45, followUpId: fu.id });
  }

  // Reminders due today or earlier, capped below any overdue promise.
  for (const r of c.openReminders) {
    const late = days(r.dueAt);
    if (late < 0) continue;
    steps.push({
      kind: "reminder",
      title: capitalize(r.reason),
      why: late === 0 ? "Your reminder for today." : `Your reminder was due ${ago(late)}.`,
      urgency: "now",
      score: 95 + Math.min(late, 4),
      reminderId: r.id,
    });
  }

  if (c.pendingDrafts > 0) {
    const one = c.pendingDrafts === 1;
    steps.push({
      kind: "send_draft",
      title: one ? "Send the draft that's waiting" : `Send the ${c.pendingDrafts} drafts that are waiting`,
      why: one ? "Your assistant drafted it; reply 👍 on iMessage once it's sent." : "Your assistant drafted them; reply 👍 on iMessage as each one is sent.",
      urgency: "now",
      score: 85,
    });
  }

  // A fresh intro: reply fast. Contact around or after the intro counts as having connected.
  let introPending = false;
  if (c.introducedBy) {
    const age = days(c.introducedBy.at);
    const connected = c.lastContactAt != null && days(c.introducedBy.at, c.lastContactAt) >= -INTRO_GRACE_DAYS;
    if (age <= INTRO_WINDOW_DAYS && !connected) {
      introPending = true;
      const who = c.introducedBy.name;
      const identified = f.lpPipeline && isLp(c) && c.lpStage === "identified";
      steps.push({
        kind: "meet_intro",
        title: identified
          ? `Reply to ${who}'s intro and book a first meeting`
          : age > INTRO_STALE_DAYS
            ? `Follow up on ${who}'s intro, and own the delay`
            : `Follow up on ${who}'s intro`,
        why: c.lastContactAt
          ? `${who} introduced you ${ago(age)}; you haven't been in touch since.`
          : `${who} introduced you ${ago(age)} and you haven't connected yet.`,
        urgency: "now",
        // Fresh intros matter most: a reply within a day or two is what counts.
        score: 92 - Math.min(Math.max(age, 0), 20) / 2,
        nextStage: identified ? "intro_made" : undefined,
      });
    }
  }

  // The raise: one step per LP in an active stage (prospects and re-upping LPs alike).
  let raiseStepAdded = introPending;
  if (!introPending && f.lpPipeline && c.lpStage && ACTIVE_LP_STAGES.includes(c.lpStage) && isLp(c)) {
    raiseStepAdded = true;
    const stage = LP_STAGE_LABELS[c.lpStage];
    const play = LP_PLAYBOOK[c.lpStage];
    const aim = play.next ? ` Next milestone: ${LP_STAGE_LABELS[play.next]}.` : "";
    const nextStage = play.next ?? undefined;
    if (c.health === "cold" && since != null) {
      steps.push({
        kind: "advance_lp",
        title: "Re-engage: share a fund update and ask if it's still a fit",
        why: `In your raise at ${stage}, but it's been ${gap(since)}.`,
        urgency: "now",
        score: 80,
      });
    } else if (since == null) {
      steps.push({ kind: "advance_lp", title: lpStep(c, c.lpStage), why: `In your raise at ${stage}; nothing logged yet.${aim}`, urgency: "soon", score: 60, nextStage });
    } else {
      const quiet = since >= LP_MOMENTUM_DAYS || c.health === "due";
      const step: NextStep = quiet
        ? { kind: "advance_lp", title: lpStep(c, c.lpStage), why: `In your raise at ${stage}; last touch ${ago(since)}.${aim}`, urgency: c.health === "due" ? "now" : "soon", score: 70, nextStage }
        : { kind: "raise_next", title: lpStep(c, c.lpStage), why: `In your raise at ${stage}; you were in touch ${ago(since)}.${aim}`, urgency: "later", score: 20, nextStage };
      // The stage clock (spec 0005): a meeting or call since the stage was set means the log has outrun it;
      // failing that, a stage that has sat too long with nothing planned needs a move that forces an answer.
      const early = c.lpStage === "identified" || c.lpStage === "intro_made";
      const met = early && !isPersonal(c.roles) ? (c.learned?.deepSinceStage ?? null) : null;
      const atStage = stageDays(c.lpStageSince, now, tz);
      const stall = stallLevel(c.lpStage, atStage);
      if (met) {
        steps.push({ ...step, title: LP_PLAYBOOK.first_meeting.step, why: `You met or spoke ${ago(days(met.lastAt))}, but the stage still says ${stage}.`, nextStage: "first_meeting", learned: true });
      } else if (stall !== "none" && !hasPlan(c, now, tz)) {
        const stuck = stall === "stuck";
        steps.push({
          kind: "advance_lp",
          title: unstickStep(c, c.lpStage),
          why: `At ${stage} for at least ${atStage} days; you last spoke ${ago(since)}.${aim}`,
          urgency: quiet && (c.health === "due" || c.lpStage === "data_room" || c.lpStage === "soft_commit") ? "now" : "soon",
          // Touched lately, only a stuck stage is worth a row on This week (60+).
          score: quiet ? (stuck ? 78 : 75) : stuck ? 62 : 40,
          nextStage,
          learned: true,
        });
      } else {
        steps.push(step);
      }
    }
  }

  if (c.health === "never" && !raiseStepAdded) {
    const t = tailoredFirstContact(c, f);
    steps.push({ kind: "first_contact", title: t ?? "Get in touch", why: `Nothing logged with ${c.name} yet.`, urgency: "soon", score: 60, generic: !t });
  }

  // Close the loop with whoever made an intro you've since followed up on.
  for (const intro of c.introsGiven) {
    if (!intro.metAt || days(intro.at) > INTRO_LOOKBACK_DAYS || days(intro.metAt) > INTRO_WINDOW_DAYS) continue;
    if (c.lastNonIntroContactAt && c.lastNonIntroContactAt >= intro.metAt) continue;
    steps.push({
      kind: "close_intro_loop",
      title: `Thank ${c.name} and say how it went with ${intro.toName}`,
      why: `${c.name} introduced you to ${intro.toName}, and you've since been in touch.`,
      urgency: "soon",
      score: 55,
    });
    break;
  }

  // Deals (spec 0007): what the deal asks of its lead contact, and what is owed to whoever sent one.
  const deal = dealSteps(c, now, tz, f);
  if (deal[0]) standInForFirstTouch(steps, deal[0], c.deal?.stage === "new");
  steps.push(...deal, ...sourceLoopSteps(c, now, tz, f));

  // What the log has taught stays out of the way of a raise step or a pending intro, as a reach-out does;
  // it stands aside for a deal step too, so nobody is called slipping while their deal is speaking.
  // The rhythm is learned from conversations, so it is measured against the last one: a note since then is not a beat of it.
  const talked = c.learned?.lastTalkAt ? Math.max(days(c.learned.lastTalkAt), since ?? 0) : since;
  const rhythm = raiseStepAdded || deal.length > 0 ? null : trustedRhythm(c, talked);

  if (!raiseStepAdded && since != null) {
    const t = tailoredReachOut(c, f);
    const quality = f.dealSources && c.roles.includes("deal_source") ? (c.dealSourceQuality === "high" ? 5 : c.dealSourceQuality === "low" ? -10 : 0) : 0;
    // A schedule the rhythm has outgrown, or someone slipping the schedule can't see, replaces the schedule's own step.
    const pace = { customCadence: f.customCadence, now, timeZone: tz, notedSince: talked != null && talked > since };
    const paced = rhythm == null || talked == null ? [] : rhythmSteps(c, talked, rhythm, { title: t ?? "Reach out", generic: !t, quality }, pace);
    if (paced.length > 0) {
      steps.push(...paced);
    } else if (c.cadenceDays && (c.health === "cold" || c.health === "due")) {
      const over = since / c.cadenceDays - 1;
      steps.push({
        kind: "reach_out",
        title: t ?? "Reach out",
        why: `It's been ${gap(since)}; you aim for ${every(c.cadenceDays)}.`,
        urgency: c.health === "cold" ? "now" : "soon",
        score: (c.health === "cold" ? 50 + Math.min(Math.round(over * 10), 20) : 40) + quality,
        generic: !t,
      });
    } else if (c.cadenceDays && (c.health === "fresh" || c.health === "warm")) {
      // Health counts 24-hour periods; the calendar can say the next touch is due already.
      const dueIn = c.cadenceDays - since;
      if (dueIn <= 0) {
        const when = dueIn === 0 ? "and that's today" : `and that was ${ago(-dueIn)}`;
        steps.push({ kind: "reach_out", title: t ?? "Reach out", why: `You aim for ${every(c.cadenceDays)}, ${when}.`, urgency: "soon", score: 38 + quality, generic: !t });
      } else {
        const dueOn = dayAfter(c.lastContactAt!, c.cadenceDays, tz);
        steps.push({ kind: "all_good", title: "Nothing needed right now", why: `You were in touch ${ago(since)}; next touch around ${shortDay(dueOn)}.`, urgency: "later", score: 0, dueOn });
      }
    }
  }

  if (c.health === "no_cadence") {
    steps.push({
      kind: "set_cadence",
      title: "Decide how often to keep in touch",
      why: "Pick how often, and they'll come up on This week when it's time.",
      urgency: "later",
      score: 5,
      // When the log already shows how often they talk, the step names that schedule and offers it in one tap.
      ...(rhythm == null ? null : suggestedSchedule(rhythm, f.customCadence)),
    });
  }

  return rank(steps);
}

/**
 * A deal's step is its company's wording of a first contact, and at New of the
 * intro to answer ("Take Paul's intro to Halcyon"): one act, so it is shown
 * once, in the deal's words. At New the deal step keeps the rank the step it
 * replaces had; later in the deal the table's own urgency stands. An LP's
 * intro keeps its own step: it moves their stage.
 */
function standInForFirstTouch(steps: NextStep[], deal: NextStep, isNew: boolean): void {
  const same = (s: NextStep) => s.kind === "first_contact" || (isNew && s.kind === "meet_intro" && s.nextStage == null);
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!same(s)) continue;
    if (isNew) {
      deal.score = Math.max(deal.score, s.score);
      deal.urgency = moreUrgent(deal.urgency, s.urgency);
    }
    steps.splice(i, 1);
  }
}

/** Owed to someone who sent the owner a person or a deal: it leads even a reach-out with wording of its own. */
const LOOPS: NextStepKind[] = ["close_intro_loop", "source_loop"];
/** Reasons to get in touch that say more than a generic "Reach out". */
const STANDS_IN: NextStepKind[] = ["keep_promise", "promise_soon", "open_promise", "deal", ...LOOPS];
const hasTarget = (s: NextStep) => s.followUpId != null || s.reminderId != null;

/**
 * Order the steps. A specific reason to get in touch (a promise, a deal's
 * step, a thank-you) stands in for a generic "Reach out" and is at least as
 * urgent; a thank-you, or word back to whoever sent a deal, leads a cold
 * introducer; "nothing needed" only stands alone; the same action never shows
 * twice (a promise or reminder keeps its one-tap action). Slipping is a
 * reach-out the rhythm raised, and is treated as one; whatever leads in its
 * place is marked `slipping`.
 */
function rank(steps: NextStep[]): NextStep[] {
  let out = [...steps];
  const reach = out.find((s) => s.kind === "reach_out" || s.kind === "slipping");
  const slip = reach?.kind === "slipping" ? reach : null;
  if (reach) {
    const kinds = reach.generic ? STANDS_IN : LOOPS;
    const specific = out.filter((s) => kinds.includes(s.kind)).sort((a, b) => b.score - a.score)[0];
    if (specific) {
      const lifted = specific.score <= reach.score;
      if (lifted) specific.score = reach.score + 1;
      // Whatever leads or replaces the reach-out is at least as urgent as it was.
      if (lifted || reach.generic) specific.urgency = moreUrgent(specific.urgency, reach.urgency);
      if (reach.generic) out = out.filter((s) => s !== reach);
    }
  }
  if (out.some((s) => s.kind !== "all_good" && s.kind !== "set_cadence" && s.urgency !== "later")) out = out.filter((s) => s.kind !== "all_good");
  out.sort((a, b) => b.score - a.score);
  const kept: NextStep[] = [];
  const at = new Map<string, number>();
  for (const s of out) {
    const key = s.title.trim().toLowerCase();
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, kept.length);
      kept.push(s);
    } else if (!hasTarget(kept[i]) && hasTarget(s)) {
      // Same words twice: keep the higher rank, but as the promise or reminder it is.
      kept[i] = { ...s, score: kept[i].score, urgency: moreUrgent(kept[i].urgency, s.urgency) };
    }
  }
  // When a promise or thank-you leads instead, it says they are slipping and why, so This week still lists them.
  if (slip && kept[0] && kept[0] !== slip) kept[0] = { ...kept[0], slipping: true, learnedNote: kept[0].learnedNote ?? slip.learnedNote };
  return kept;
}

/** The next step and up to `also` more. */
export function topSteps(c: ContactSnapshot, now: Date, f: FeatureFlags, timeZone = "UTC", also = 2): { next: NextStep | null; more: NextStep[] } {
  const all = nextSteps(c, now, f, timeZone);
  return { next: all[0] ?? null, more: all.slice(1, 1 + also).filter((s) => s.kind !== "all_good") };
}
