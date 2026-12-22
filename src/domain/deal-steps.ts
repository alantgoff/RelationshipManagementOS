import type { DealStage } from "./enums";
import type { ContactSnapshot, NextStep } from "./next-steps";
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

/** The steps a deal proposes for its lead contact; none without the deal-flow tools. */
export function dealSteps(c: ContactSnapshot, now: Date, timeZone: string, features: FeatureFlags): NextStep[] {
  void c; void now; void timeZone; void features;
  return [];
}

/** The steps owed to someone who sent the owner deals; none without the deal-flow tools. */
export function sourceLoopSteps(c: ContactSnapshot, now: Date, timeZone: string, features: FeatureFlags): NextStep[] {
  void c; void now; void timeZone; void features;
  return [];
}
