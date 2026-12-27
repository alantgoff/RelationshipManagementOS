import { localDate, zonedParts } from "@/lib/time";

/**
 * Calendar days in the owner's timezone, shared by the decision model and the
 * steps that come from a deal. A leaf module: a day is a date on the owner's
 * calendar, never a 24-hour span.
 */

const DAY_MS = 86_400_000;

/** A YYYY-MM-DD day as a count of days, so two of them subtract. */
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** Calendar days from `from` to `to` in `tz` (positive when `to` is later). */
export function calendarDaysBetween(from: Date, to: Date, tz: string): number {
  return Math.round(dayNumber(localDate(to, tz)) - dayNumber(localDate(from, tz)));
}

/** Calendar days from today in `tz` to `day` (YYYY-MM-DD): 0 today, negative once it has passed. */
export function daysUntil(day: string, now: Date, tz: string): number {
  return Math.round(dayNumber(day) - dayNumber(localDate(now, tz)));
}

/** The calendar day `n` days after `d` in `tz`, as YYYY-MM-DD. */
export function dayAfter(d: Date, n: number, tz: string): string {
  return new Date((dayNumber(localDate(d, tz)) + n) * DAY_MS).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD day as a person would write it: "Mar 3". */
export function shortDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The calendar quarter a moment falls in, in `tz`, as a count of quarters: the one before is one less. */
export function quarterOf(at: Date, tz: string): number {
  const { year, month } = zonedParts(at, tz);
  return year * 4 + Math.floor((month - 1) / 3);
}

/** A quarter as an investor writes it: "Q4 2026". */
export const quarterLabel = (quarter: number): string => `Q${(quarter % 4) + 1} ${Math.floor(quarter / 4)}`;
