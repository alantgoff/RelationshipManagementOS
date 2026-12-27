import { localDate, safeTimeZone } from "@/lib/time";
import type { LpStage } from "./enums";

/**
 * The clock on an LP stage (spec 0005 §2): how long someone has sat where they
 * are in the raise, and when that is too long. A leaf module; the decision
 * model applies its own "the owner already has a plan" check on top.
 */

/** Days at a stage before it counts as stalled; twice this is stuck. Committed and passed have no clock. */
export const STALL_DAYS: Partial<Record<LpStage, number>> = { identified: 30, intro_made: 14, first_meeting: 21, data_room: 30, soft_commit: 21 };

/** What to do about a stage that has sat too long: one move that forces an answer. */
export const UNSTICK: Partial<Record<LpStage, string>> = {
  identified: "Reach out directly this week, or take them off the list",
  intro_made: "Offer two times for a first meeting",
  first_meeting: "Send the deck and ask directly whether the fund is a fit",
  data_room: "Ask what's still open and when they'll decide",
  soft_commit: "Send subscription docs with a closing date",
};

export type StallLevel = "none" | "stalled" | "stuck";

/**
 * Calendar days in the owner's timezone since the stage was set, or null when
 * the clock is unknown. Stages set before the clock existed were backfilled
 * from the record's last edit, so this is a lower bound: say "at least".
 */
export function stageDays(lpStageSince: Date | null | undefined, now: Date, timeZone: string): number | null {
  if (!lpStageSince) return null;
  const tz = safeTimeZone(timeZone);
  return (Date.parse(localDate(now, tz)) - Date.parse(localDate(lpStageSince, tz))) / 86_400_000;
}

export function stallLevel(stage: LpStage, days: number | null): StallLevel {
  const limit = STALL_DAYS[stage];
  if (limit == null || days == null || days < limit) return "none";
  return days >= 2 * limit ? "stuck" : "stalled";
}
