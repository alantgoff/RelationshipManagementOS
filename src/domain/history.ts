import type { InteractionType } from "./enums";

/**
 * What the owner's own log teaches about one relationship (spec 0005 §1).
 * Pure: a function of the logged touches, the moment and the owner's timezone.
 * Every claim has a minimum-data bar; below it the fields are null or zero and
 * the decision model behaves exactly as spec 0004.
 */

/** How far back conversations are read. */
export const HISTORY_LOOKBACK_DAYS = 730;

export interface Touch {
  at: Date;
  type: InteractionType;
}

/** How often the two of them really talk: the median gap between conversations. */
export interface Rhythm {
  days: number;
  /** How many gaps the median was taken over (4 to 6). */
  gaps: number;
}

export interface Learned {
  /** Distinct days with a conversation in the lookback window (notes are not conversations). */
  contactDays: number;
  rhythm: Rhythm | null;
  /** Used gaps that ended after the record was last edited: history the current settings have lived through. */
  gapsSinceEdit: number;
  /** Meetings and calls on a day after the day the LP stage was set. */
  deepSinceStage: { count: number; lastAt: Date } | null;
}

/** The median, with a half rounding up (an even count takes the mean of the middle two). 0 for an empty list. */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2 + 0.5);
}

const CUSTOM_LADDER = [7, 14, 21, 30, 45, 60, 90, 120, 180];
/** The four schedules offered before custom ones unlock (PersonForm's CADENCE_PRESETS). */
const PRESET_LADDER = [14, 30, 60, 90];

/**
 * The schedule to suggest for a rhythm of `rhythmDays`: the smallest ladder
 * value at or above 0.8 of it, or null when the ladder has none.
 */
export function suggestedCadence(rhythmDays: number, custom: boolean): number | null {
  const ladder = custom ? CUSTOM_LADDER : PRESET_LADDER;
  return ladder.find((d) => d >= 0.8 * rhythmDays) ?? null;
}

export function learnHistory(
  input: { touches: Touch[]; recordEditedAt: Date; lpStageSince: Date | null },
  now: Date,
  timeZone: string,
): Learned {
  // Contract stub (spec 0005 §1): replaced by the signals work package.
  void input;
  void now;
  void timeZone;
  return { contactDays: 0, rhythm: null, gapsSinceEdit: 0, deepSinceStage: null };
}
