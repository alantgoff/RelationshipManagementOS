/**
 * Timezone helpers built on Intl, so the server (UTC on Vercel) can reason in
 * the owner's local time: "Friday", "7:30 brief", quiet hours.
 */

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Fall back to UTC for unknown zones instead of throwing deep in a cron job. */
export function safeTimeZone(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : "UTC";
}

/** The zone's clock at `t`, as the same reading in UTC. Asking Intl is slow, so prefer `localClock`. */
function readClock(t: number, tz: string): number {
  const p = Object.fromEntries(formatter(tz).formatToParts(t).map(({ type, value }) => [type, Number(value)]));
  const at = new Date(0);
  at.setUTCFullYear(p.year, p.month - 1, p.day);
  return at.setUTCHours(p.hour, p.minute);
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** How far each zone's clock is from UTC on a UTC day, or null on a day it changes. */
const dayOffsets = new Map<string, Map<number, number | null>>();

/**
 * `readClock`, remembering the offset of each UTC day: a page asks about
 * thousands of moments on a few hundred days. A day the clocks change, and
 * anything before 1980 (some offsets then had seconds), is read each time.
 */
function localClock(date: Date, tz: string): number {
  const t = Math.floor(date.getTime() / MINUTE_MS) * MINUTE_MS;
  const day = Math.floor(t / DAY_MS);
  if (!(day >= 3652)) return readClock(date.getTime(), tz);
  let offsets = dayOffsets.get(tz);
  if (!offsets) dayOffsets.set(tz, (offsets = new Map()));
  let offset = offsets.get(day);
  if (offset === undefined) {
    const start = readClock(day * DAY_MS, tz) - day * DAY_MS;
    offset = readClock((day + 1) * DAY_MS, tz) - (day + 1) * DAY_MS === start ? start : null;
    offsets.set(day, offset);
  }
  return offset === null ? readClock(t, tz) : t + offset;
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const at = new Date(localClock(date, tz));
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate(), hour: at.getUTCHours(), minute: at.getUTCMinutes(), weekday: at.getUTCDay() };
}

/** The local calendar day as a count of days, so two of them subtract. */
export const localDayNumber = (date: Date, tz: string): number => Math.floor(localClock(date, tz) / DAY_MS);

/** Local calendar date, YYYY-MM-DD. */
export const localDate = (date: Date, tz: string): string => new Date(localClock(date, tz)).toISOString().slice(0, 10);

/** Words a YYYY-MM-DD day the way `options` ask. Make one per wording and keep it: making it is the slow part. */
export function dayWriter(options: Intl.DateTimeFormatOptions): (day: string) => string {
  const { format } = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
  return (day) => format(new Date(`${day}T12:00:00Z`));
}

export function weekdayName(date: Date, tz: string): string {
  return WEEKDAYS[zonedParts(date, tz).weekday];
}

/** Minutes since local midnight. */
export function localMinutes(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  return p.hour * 60 + p.minute;
}

/** "07:30" → 450. Returns null for malformed input. */
export function parseHM(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Whether `minutes` falls in [start, end), where the window may wrap past midnight. */
export function inWindow(minutes: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/**
 * The UTC instant for a local wall-clock time on a local date, e.g. noon on
 * 2026-10-02 in America/New_York. Handles DST by re-checking the offset.
 */
export function zonedTimeToUtc(dateStr: string, hour: number, minute: number, tz: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`Invalid date ${dateStr}; use YYYY-MM-DD`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) {
    throw new Error(`Invalid date ${dateStr}: no such day`);
  }
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Invalid time ${hour}:${minute}`);
  }
  const guess = Date.UTC(y, mo - 1, d, hour, minute);
  const offsetAt = (t: number) => localClock(new Date(t), tz) - t;
  const first = guess - offsetAt(guess);
  return new Date(guess - offsetAt(first));
}

/** Add whole days to a YYYY-MM-DD date. */
export function addDays(dateStr: string, days: number): string {
  const [y, mo, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d + days)).toISOString().slice(0, 10);
}
