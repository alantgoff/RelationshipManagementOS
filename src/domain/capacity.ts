/**
 * How many people the owner really reaches in a week, and how This week is
 * sized to it (spec 0005 §3). Pure.
 */

export interface Capacity {
  /** Median distinct people reached per active week, over the last 8 complete weeks. */
  typical: number;
  /** How many rows This week leads with: clamp(typical + 1, 3, 12). */
  focusSize: number;
  /** Distinct people reached so far this week. */
  reachedThisWeek: number;
}

/** Monday-Sunday week number of a YYYY-MM-DD day. */
export function weekIndex(day: string): number {
  // 1970-01-01 was a Thursday: shift by 3 so weeks start on Monday.
  return Math.floor((Date.parse(`${day}T00:00:00Z`) / 86_400_000 + 3) / 7);
}

/**
 * The owner's pace, or null when it isn't measured yet. `touches` are
 * conversations (not notes) from the last 70 days; `firstLoggedAt` is when the
 * owner's first log was saved.
 */
export function learnCapacity(touches: { personId: string; at: Date }[], firstLoggedAt: Date | null, now: Date, timeZone: string): Capacity | null {
  // Contract stub (spec 0005 §3): replaced by the signals work package.
  void touches;
  void firstLoggedAt;
  void now;
  void timeZone;
  return null;
}

/**
 * Split ranked rows into the ones to lead with and the ones that can wait.
 * Must-dos are never folded; new rows take at most a third of the places.
 */
export function splitFocus<T>(rows: T[], isMustDo: (r: T) => boolean, isNew: (r: T) => boolean, cap: Capacity): { focus: T[]; later: T[] } {
  // Contract stub (spec 0005 §3): replaced by the signals work package.
  void isMustDo;
  void isNew;
  void cap;
  return { focus: rows, later: [] };
}

/** The header sentence for a folded This week. */
export function capacityLine(cap: Capacity, focus: number, later: number): string {
  // Contract stub (spec 0005 §3): replaced by the signals work package.
  void cap;
  void focus;
  void later;
  return "";
}
