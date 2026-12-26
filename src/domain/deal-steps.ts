import { safeTimeZone } from "@/lib/time";
import { calendarDaysBetween, daysUntil, shortDay } from "./calendar-days";
import { DEAL_STAGE_LABELS, type DealStage } from "./enums";
import { hasPlan } from "./learned-steps";
import type { ContactSnapshot, NextStep } from "./next-steps";
import { ago, plural } from "./phrases";
import type { FeatureFlags } from "./progression";

/**
 * Next steps that come from a deal (spec 0007 section 3). Pure, like the rest
 * of the decision model: a deal's step belongs to the company's lead contact,
 * and the person who sent a deal gets a step to hear how it went. Days are
 * calendar days in the owner's timezone.
 */

/** A company's deal, as its lead contact carries it. */
export interface DealSnapshot {
  companyId: string;
  company: string;
  stage: DealStage;
  /** When the stage last changed to its current value. */
  stageSince: Date | null;
  /** tracking: the day to check back, YYYY-MM-DD in the owner's timezone. */
  revisitOn: string | null;
  /** tracking: when that day was last picked; unknown on older records, where the stage clock stands in. */
  revisitSetAt?: Date | null;
  /** Who sent the deal: what to call them in a sentence. */
  sourceName: string | null;
  /** The latest conversation with anyone at the company. A note is not one. */
  lastContactAt: Date | null;
  /** The latest meeting or call with anyone at the company. */
  lastMeetingAt: Date | null;
  /** passed: when the owner said the founder already knows. */
  toldAt?: Date | null;
}

/** A deal this person sent the owner. */
export interface SourcedDeal {
  companyId: string;
  company: string;
  stage: DealStage;
  stageSince: Date | null;
}

/** Where a one-tap move takes a deal next; null where a deal rests. */
export const DEAL_NEXT: Record<DealStage, DealStage | null> = {
  new: "met",
  met: "diligence",
  diligence: "partner_meeting",
  partner_meeting: "term_sheet",
  term_sheet: "won",
  won: null,
  passed: null,
  lost: null,
  tracking: null,
};

/** Tracking with no date checks back this many days out. */
export const TRACKING_DEFAULT_DAYS = 90;
/** A pass is owed to the founder for this long. */
export const PASS_NOTE_DAYS = 14;
/** The person who sent a deal hears how it went within this long of it moving. */
export const SOURCE_LOOP_DAYS = 30;

/** A conversation this many days before the stage started still counts as since the deal: it is often logged first. */
const DEAL_GRACE_DAYS = 3;
/** A meeting or call this many days before the stage started is still the one it is about: the stage is often recorded later. */
const RECENT_MEETING_DAYS = 14;
/** The owner is reminded this many days before the day they picked to check back, and a conversation from then on is the check-back. */
const CHECK_BACK_DAYS = 7;
/** An unanswered first note turns into a nudge, then an urgent one; sooner when someone vouched for the company. */
const FIRST_CALL_NUDGE = { cold: { soon: 7, now: 14 }, sent: { soon: 5, now: 10 } };
/** Stages where the owner's own plan (`hasPlan`, spec 0005) speaks instead of the deal. */
const PLAN_SPEAKS: DealStage[] = ["met", "diligence", "tracking"];
/** What whoever sent a deal hears about: it moved past New, it was parked, or it ended. */
const REPORTED: DealStage[] = ["met", "diligence", "partner_meeting", "term_sheet", "won", "passed", "lost", "tracking"];

type Proposal = Pick<NextStep, "title" | "why" | "urgency" | "score" | "dealStageTo" | "dealOffer">;

const propose = (title: string, why: string, urgency: NextStep["urgency"], score: number): Proposal => ({ title, why, urgency, score });

/** Tracking goes by the day the owner chose to check back, not by the stage clock. */
function checkBack(deal: DealSnapshot, now: Date, tz: string): Proposal | null {
  if (!deal.revisitOn) return null;
  const away = daysUntil(deal.revisitOn, now, tz);
  // Written this way round so a day that cannot be read proposes nothing, as a day far off does.
  if (!(away <= CHECK_BACK_DAYS)) return null;
  const picked = deal.revisitSetAt ?? deal.stageSince;
  const pickedAgo = picked ? calendarDaysBetween(picked, now, tz) : null;
  // A conversation in the week before the day, or after it, is the check-back: what is left is the decision, made on
  // the deal itself. The one that led the owner to pick this day is not: only a conversation on a later day answers it.
  const spoke = deal.lastContactAt ? calendarDaysBetween(deal.lastContactAt, now, tz) : null;
  if (spoke != null && spoke >= 0 && spoke <= CHECK_BACK_DAYS - away && (pickedAgo == null || spoke < pickedAgo)) {
    return { ...propose(`Decide on ${deal.company}: back in the pipeline, a new day, or a pass`, `You checked back ${ago(spoke)}.`, "soon", 62), dealOffer: "open" };
  }
  // A day picked less than a week ahead needs no week's notice: the owner has only just chosen it.
  if (pickedAgo != null && pickedAgo + away < CHECK_BACK_DAYS && away > 1) return null;
  const title = `Check back with ${deal.company}`;
  const planned = `You planned to check back on ${shortDay(deal.revisitOn)}`;
  if (away > 0) return propose(title, `${planned}.`, "soon", 62);
  return propose(title, away === 0 ? `${planned}.` : `${planned}; that was ${ago(-away)}.`, "now", 72);
}

/** What the deal asks of its lead contact (`founder`) today, or null when it asks nothing. */
function proposal(deal: DealSnapshot, founder: string, now: Date, tz: string): Proposal | null {
  if (deal.stage === "tracking") return checkBack(deal, now, tz);
  const started = deal.stageSince;
  // Every other step reads the stage clock; without one there is nothing true to say.
  if (!started) return null;
  const days = (from: Date, to: Date = now) => calendarDaysBetween(from, to, tz);
  const co = deal.company;
  const last = deal.lastContactAt;
  const atStage = days(started);
  // Quiet runs from the later of the stage starting and the last conversation with anyone there.
  const quiet = last ? Math.min(atStage, days(last)) : atStage;
  /** How many days ago a conversation was, when it counts as since the deal; null when it doesn't, or there is none. */
  const sinceDeal = (at: Date | null) => (at != null && days(started, at) >= -DEAL_GRACE_DAYS ? days(at) : null);

  switch (deal.stage) {
    case "new": {
      const met = deal.lastMeetingAt ? days(deal.lastMeetingAt) : null;
      // The log has outrun the stage: one tap puts it right. A call shortly before the deal was started counts too,
      // measured from the start, so the same call does not stop counting as the days pass.
      if (met != null && days(deal.lastMeetingAt!, started) <= RECENT_MEETING_DAYS) {
        return { ...propose(`Move ${co} to Met`, `You spoke ${ago(Math.max(met, 0))}, but the deal still says New.`, "soon", 64), dealStageTo: "met" };
      }
      const wrote = sinceDeal(last);
      if (wrote != null) {
        // A first note with no call is still the owner's move once it has gone quiet.
        const nudge = deal.sourceName ? FIRST_CALL_NUDGE.sent : FIRST_CALL_NUDGE.cold;
        const [urgency, score]: [NextStep["urgency"], number] = quiet >= nudge.now ? ["now", 68] : quiet >= nudge.soon ? ["soon", 62] : ["later", 30];
        return propose(`Book a first call with ${co}`, `You reached out ${ago(wrote)}; no call yet.`, urgency, score);
      }
      // Someone vouched for this one: a slow reply costs the owner with two people.
      if (deal.sourceName) return propose(`Take ${deal.sourceName}'s intro to ${co}`, `${deal.sourceName} sent you ${co} ${ago(atStage)}.`, "now", 84);
      const waiting = atStage >= 7;
      // Whatever was said before the deal began is on file: say so, not "nothing logged".
      const before = last ? `you were last in touch ${ago(Math.max(days(last), 0))}` : "nothing logged yet";
      return propose(`Reach out to ${co}`, `New in your deal flow ${ago(atStage)}; ${before}.`, waiting ? "now" : "soon", waiting ? 66 : 58);
    }
    case "met": {
      // The decision is owed since they last spoke, not since the stage was recorded: the tap often comes days after
      // the call. A meeting long before the stage was set is not the one it records, so the stage clock stands in.
      const spoke = deal.lastMeetingAt != null && days(deal.lastMeetingAt, started) <= RECENT_MEETING_DAYS ? Math.max(days(deal.lastMeetingAt), 0) : null;
      const since = spoke ?? atStage;
      if (since < 7) {
        return propose(`Send ${co} a follow-up and decide the next step`, spoke != null ? `You spoke ${ago(spoke)}.` : `At Met since ${ago(atStage)}.`, "later", 30);
      }
      const title = `Decide on ${co}: a next meeting, or a clear pass`;
      const waited = spoke != null ? `${plural(spoke, "day")} since you last spoke` : `${plural(atStage, "day")} at Met`;
      if (since < 14) return { ...propose(title, `It's been ${waited}.`, "soon", 68), dealOffer: "open" };
      return { ...propose(title, `${waited[0].toUpperCase()}${waited.slice(1)}: founders remember a slow no.`, "now", 76), dealOffer: "open" };
    }
    case "diligence": {
      if (quiet < 7) return null;
      const long = atStage >= 21;
      // With no conversation logged, "since" is the time at the stage (spec 0007 section 3).
      const since = last ? days(last) : atStage;
      return propose(`Move ${co}'s diligence forward`, `In diligence for ${plural(atStage, "day")}; last conversation ${ago(since)}.`, long ? "now" : "soon", long ? 77 : 70);
    }
    case "partner_meeting":
      return quiet >= 3 ? propose(`Give ${co} an answer after the partner meeting`, `At partner meeting for ${plural(atStage, "day")}.`, "now", 82) : null;
    case "term_sheet":
      return quiet >= 2 ? propose(`Close ${co}: where is the term sheet?`, `Term sheet out for ${plural(atStage, "day")}.`, "now", 88) : null;
    case "passed": {
      // A conversation on or after the day of the pass counts as having told them; so does the owner saying they
      // already know (the pass is often recorded after the call that gave it).
      const told = deal.toldAt != null || (last != null && days(started, last) >= 0);
      if (told || atStage > PASS_NOTE_DAYS) return null;
      return { ...propose(`Tell ${founder} it's a pass, and why`, `You passed on ${co} ${ago(atStage)}; nothing logged with them since.`, "soon", 63), dealOffer: "told" };
    }
    default:
      return null;
  }
}

/** The steps a deal proposes for its lead contact; none without the deal-flow tools. */
export function dealSteps(c: ContactSnapshot, now: Date, timeZone: string, features: FeatureFlags): NextStep[] {
  const deal = c.deal;
  if (!features.dealFlow || !deal) return [];
  const tz = safeTimeZone(timeZone);
  if (PLAN_SPEAKS.includes(deal.stage) && hasPlan(c, now, tz)) return [];
  const step = proposal(deal, c.name, now, tz);
  return step ? [{ kind: "deal", ...step, companyId: deal.companyId, company: deal.company }] : [];
}

/** The steps owed to someone who sent the owner deals; none without the deal-flow tools. */
export function sourceLoopSteps(c: ContactSnapshot, now: Date, timeZone: string, features: FeatureFlags): NextStep[] {
  if (!features.dealFlow || !c.sourced?.length) return [];
  const tz = safeTimeZone(timeZone);
  // An intro they made is not hearing back, so the last contact that wasn't one decides (as closing an intro loop does).
  const heard = c.lastNonIntroContactAt;
  const owed = c.sourced
    .flatMap((d) => (d.stageSince && REPORTED.includes(d.stage) ? [{ ...d, stageSince: d.stageSince, moved: calendarDaysBetween(d.stageSince, now, tz) }] : []))
    .filter((d) => d.moved <= SOURCE_LOOP_DAYS && !(heard && calendarDaysBetween(d.stageSince, heard, tz) >= 0))
    // One step per source, for the deal that matters most: an investment, else the most recent move.
    .sort((a, b) => Number(b.stage === "won") - Number(a.stage === "won") || b.stageSince.getTime() - a.stageSince.getTime());
  const d = owed[0];
  if (!d) return [];
  const co = d.company;
  const about = { kind: "source_loop" as const, companyId: d.companyId, company: co };
  if (d.stage === "won") {
    return [{ ...about, title: `Thank ${c.name}: ${co} became an investment`, why: `You invested in ${co}, which ${c.name} sent you.`, urgency: "now", score: 80 }];
  }
  if (d.stage === "passed" || d.stage === "lost") {
    const title = d.stage === "lost" ? `Tell ${c.name} how ${co} ended` : `Tell ${c.name} you passed on ${co}, and what you're looking for`;
    return [{ ...about, title, why: `${co}, which they sent you, ended ${ago(d.moved)}.`, urgency: "soon", score: 62 }];
  }
  if (d.stage === "tracking") {
    return [{ ...about, title: `Tell ${c.name} it's too early for ${co}, and when you'll look again`, why: `You parked ${co}, which they sent you, ${ago(d.moved)}.`, urgency: "soon", score: 62 }];
  }
  return [{ ...about, title: `Tell ${c.name} how it's going with ${co}`, why: `${co}, which they sent you, moved to ${DEAL_STAGE_LABELS[d.stage]} ${ago(d.moved)}.`, urgency: "soon", score: 62 }];
}
