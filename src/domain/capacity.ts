import { addDays, localDate, safeTimeZone } from "@/lib/time";
import { median } from "./history";

/**
 * How many people the owner really reaches in a week, and how This week is
 * sized to it (spec 0005 §3). Pure.
 */

/** The pace is read off this many complete weeks before the current one. */
const WEEKS_MEASURED = 8;
const MIN_ACTIVE_WEEKS = 5;
const MIN_PEOPLE_REACHED = 16;
/** A history backfilled in one sitting is not a measured pace: the owner must have been logging this long. */
const MIN_LOGGING_DAYS = 35;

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
  const tz = safeTimeZone(timeZone);
  const today = localDate(now, tz);
  if (!firstLoggedAt || localDate(firstLoggedAt, tz) > addDays(today, -MIN_LOGGING_DAYS)) return null;

  const reached = new Map<number, Set<string>>();
  for (const t of touches) {
    const day = localDate(t.at, tz);
    if (day > today) continue;
    const week = weekIndex(day);
    reached.set(week, (reached.get(week) ?? new Set<string>()).add(t.personId));
  }
  const thisWeek = weekIndex(today);
  const active: number[] = [];
  for (let week = thisWeek - WEEKS_MEASURED; week < thisWeek; week++) {
    const people = reached.get(week)?.size ?? 0;
    if (people > 0) active.push(people);
  }
  if (active.length < MIN_ACTIVE_WEEKS || active.reduce((a, b) => a + b, 0) < MIN_PEOPLE_REACHED) return null;

  const typical = median(active);
  return { typical, focusSize: Math.max(typical + 1, 3), reachedThisWeek: reached.get(thisWeek)?.size ?? 0 };
}

/** However many the owner reaches in a week, a list longer than this stops being a place to start. */
const MAX_FOCUS = 12;

/**
 * Split ranked rows into the ones to lead with and the ones that can wait.
 * Must-dos are never folded. New rows take at most a third of the places while
 * anyone else wants them; places nobody else wants are theirs.
 */
export function splitFocus<T>(rows: T[], isMustDo: (r: T) => boolean, isNew: (r: T) => boolean, cap: Capacity): { focus: T[]; later: T[] } {
  const must = rows.map(isMustDo);
  const mustDos = must.filter(Boolean).length;
  // What is left of the week's pace, capped; even an owner past their usual week is shown two rows to pick from.
  const k = Math.max(mustDos, Math.min(rows.length, MAX_FOCUS, Math.max(cap.focusSize - cap.reachedThisWeek, 2)));
  if (rows.length - k < 2) return { focus: rows, later: [] };

  let open = k - mustDos;
  let openToNew = Math.max(1, Math.floor(k / 3));
  const picked = rows.map((row, i) => {
    if (must[i]) return true;
    const fresh = isNew(row);
    if (open === 0 || (fresh && openToNew === 0)) return false;
    open--;
    if (fresh) openToNew--;
    return true;
  });
  // Everyone left is new: they fill the places nobody else wanted, best first.
  for (let i = 0; i < rows.length && open > 0; i++) {
    if (!picked[i]) {
      picked[i] = true;
      open--;
    }
  }
  return { focus: rows.filter((_, i) => picked[i]), later: rows.filter((_, i) => !picked[i]) };
}

const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

/** The header sentence for a folded This week. */
export function capacityLine(cap: Capacity, focus: number, later: number): string {
  const wait = `${later} more can wait.`;
  if (cap.reachedThisWeek < cap.typical) {
    return `You usually reach about ${people(cap.typical)} a week. Start with ${focus === 1 ? "this one" : `these ${focus}`}; ${wait}`;
  }
  const pace = cap.reachedThisWeek > cap.typical + 1 ? `more than your usual ${cap.typical}` : "about your usual";
  return `You've reached ${people(cap.reachedThisWeek)} this week, ${pace}. ${focus} still ${focus === 1 ? "needs" : "need"} you; ${wait}`;
}
