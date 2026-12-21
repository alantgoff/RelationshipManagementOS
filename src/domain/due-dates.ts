/**
 * Reads the day out of a promise ("send the deck by Friday") so the owner
 * doesn't have to pick it (spec 0005 §4). Pure and browser-safe: `today` is a
 * YYYY-MM-DD in the owner's zone. It never invents a date.
 */

export interface DueSuggestion {
  /** YYYY-MM-DD, today or later. */
  date: string;
  /** The words the date was read from, as written. */
  phrase: string;
}

export function suggestDueDate(text: string, today: string): DueSuggestion | null {
  // Contract stub (spec 0005 §4): replaced by the signals work package.
  void text;
  void today;
  return null;
}

/** "Due Fri, Dec 25 (from 'Friday')" */
export function dueDateHint(s: DueSuggestion): string {
  const label = new Date(`${s.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  return `Due ${label} (from '${s.phrase}')`;
}
