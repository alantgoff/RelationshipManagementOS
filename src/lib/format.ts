import { localDate } from "@/lib/time";

const DAY = 86_400_000;

export function formatDate(d: Date | string | null | undefined): string {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function daysAgo(d: Date | null | undefined, now = new Date()): string {
  if (!d) return "never";
  const days = Math.floor((now.getTime() - d.getTime()) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/** Calendar days from `from` to `to` in `timeZone` (positive when `to` is later). */
const calendarDays = (from: Date, to: Date, timeZone: string) => (Date.parse(`${localDate(to, timeZone)}T00:00:00Z`) - Date.parse(`${localDate(from, timeZone)}T00:00:00Z`)) / DAY;

/**
 * "today", "tomorrow", "in 3d", "2d overdue": whole calendar days, as the
 * next-step card counts them. A promise due today reads "today" all day, and
 * is overdue only once that day has ended. With the owner's `timeZone` the days
 * are counted there. Without one they are counted from the due time itself:
 * a date with no time is stored at noon where the owner is, so the nearest
 * whole day is the calendar difference in any zone. (Time left rounded up read
 * "tomorrow" all morning for a promise due today.)
 */
export function relativeDue(d: Date | null | undefined, now = new Date(), timeZone?: string): string {
  if (!d) return "no date";
  const days = timeZone ? calendarDays(now, d, timeZone) : Math.round((d.getTime() - now.getTime()) / DAY);
  if (days < 0) return `${-days}d overdue`;
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days}d`;
}

/** yyyy-mm-dd for <input type="date"> */
export function toDateInput(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}
