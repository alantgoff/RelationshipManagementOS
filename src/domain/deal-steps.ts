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
  /** Who sent the deal: what to call them in a sentence. */
  sourceName: string | null;
  /** The latest conversation with anyone at the company. */
  lastContactAt: Date | null;
  /** The latest meeting or call with anyone at the company. */
  lastMeetingAt: Date | null;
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
/** Stages where the owner's own plan (`hasPlan`, spec 0005) speaks instead of the deal. */
const PLAN_SPEAKS: DealStage[] = ["met", "diligence", "tracking"];
/** What whoever sent a deal hears about: it moved past New, or it ended. Tracking is neither. */
const REPORTED: DealStage[] = ["met", "diligence", "partner_meeting", "term_sheet", "won", "passed", "lost"];

type Proposal = Pick<NextStep, "title" | "why" | "urgency" | "score" | "dealStageTo">;

const propose = (title: string, why: string, urgency: NextStep["urgency"], score: number): Proposal => ({ title, why, urgency, score });

/** Tracking goes by the day the owner chose to check back, not by the stage clock. */
function checkBack(deal: DealSnapshot, now: Date, tz: string): Proposal | null {
  if (!deal.revisitOn) return null;
  const away = daysUntil(deal.revisitOn, now, tz);
  // Written this way round so a day that cannot be read proposes nothing, as a day far off does.
  if (!(away <= 7)) return null;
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
      const spoke = sinceDeal(deal.lastMeetingAt);
      // The log has outrun the stage: one tap puts it right.
      if (spoke != null) return { ...propose(`Move ${co} to Met`, `You spoke ${ago(spoke)}, but the deal still says New.`, "soon", 64), dealStageTo: "met" };
      const wrote = sinceDeal(last);
      if (wrote != null) {
        const stalled = quiet >= 7;
        return propose(`Book a first call with ${co}`, `You reached out ${ago(wrote)}; no call yet.`, stalled ? "soon" : "later", stalled ? 58 : 30);
      }
      // Someone vouched for this one: a slow reply costs the owner with two people.
      if (deal.sourceName) return propose(`Take ${deal.sourceName}'s intro to ${co}`, `${deal.sourceName} sent you ${co} ${ago(atStage)}.`, "now", 84);
      const waiting = atStage >= 7;
      return propose(`Reach out to ${co}`, `New in your deal flow ${ago(atStage)}; nothing logged yet.`, waiting ? "now" : "soon", waiting ? 66 : 58);
    }
    case "met": {
      if (atStage < 7) return propose(`Send ${co} a follow-up and decide the next step`, `First conversation ${ago(atStage)}.`, "later", 30);
      const title = `Decide on ${co}: a next meeting, or a clear pass`;
      if (atStage < 14) return propose(title, `It's been ${plural(atStage, "day")} since you met.`, "soon", 68);
      return propose(title, `${plural(atStage, "day")} since you met: founders remember a slow no.`, "now", 76);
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
      // Anything logged on or after the day of the pass counts as having told them.
      const told = last != null && days(started, last) >= 0;
      if (told || atStage > PASS_NOTE_DAYS) return null;
      return propose(`Tell ${founder} it's a pass, and why`, `You passed on ${co} ${ago(atStage)} and haven't told them.`, "soon", 63);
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
  return [{ ...about, title: `Tell ${c.name} how it's going with ${co}`, why: `${co}, which they sent you, moved to ${DEAL_STAGE_LABELS[d.stage]} ${ago(d.moved)}.`, urgency: "soon", score: 62 }];
}
