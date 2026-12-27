import { localDate, safeTimeZone } from "@/lib/time";
import type { InteractionType } from "./enums";

/**
 * What the owner's own log teaches about one relationship (spec 0005 §1).
 * Pure: a function of the logged touches, the moment and the owner's timezone.
 * Every claim has a minimum-data bar; below it the fields are null or zero and
 * the decision model behaves exactly as spec 0004.
 */

/** How far back conversations are read. */
export const HISTORY_LOOKBACK_DAYS = 730;
/** Only gaps that closed this recently say how the two of them talk now. */
const RHYTHM_WINDOW_DAYS = 540;
/** Contact days this close together are one exchange, not a rhythm. */
const EPISODE_JOIN_DAYS = 2;
const MIN_GAPS = 4;
const MAX_GAPS = 6;
/** A rhythm read off less than eight weeks of contact is a burst, not a habit. */
const MIN_SPAN_DAYS = 56;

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
  /** The latest conversation in the lookback window. The rhythm is measured against it: a note jotted since is not a beat of it. */
  lastTalkAt?: Date | null;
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

const dayNumber = (d: Date, tz: string) => Date.parse(`${localDate(d, tz)}T00:00:00Z`) / 86_400_000;

interface Episode {
  first: number;
  last: number;
}

/** Runs of sorted contact days, each day at most EPISODE_JOIN_DAYS after the one before. */
function episodesOf(days: number[]): Episode[] {
  const episodes: Episode[] = [];
  for (const day of days) {
    const current = episodes[episodes.length - 1];
    if (current && day - current.last <= EPISODE_JOIN_DAYS) current.last = day;
    else episodes.push({ first: day, last: day });
  }
  return episodes;
}

/** The median of the used gaps, or null below any bar: enough gaps, regular, not bursty, deep enough. */
function rhythmOf(gaps: number[], days: number[], episodes: number, today: number): Rhythm | null {
  if (gaps.length < MIN_GAPS) return null;
  const m = median(gaps);
  // Tenths keep the 0.6M and 1.7M band edges, and the 0.6n bar, exact.
  const regular = gaps.filter((g) => 10 * g >= 6 * m && 10 * g <= 17 * m).length;
  if (10 * regular < 6 * gaps.length) return null;
  if (days.length > 2 * episodes) return null;
  const recent = days.filter((d) => today - d <= RHYTHM_WINDOW_DAYS);
  if (recent[recent.length - 1] - recent[0] < MIN_SPAN_DAYS) return null;
  return { days: m, gaps: gaps.length };
}

export function learnHistory(
  input: { touches: Touch[]; recordEditedAt: Date; lpStageSince: Date | null },
  now: Date,
  timeZone: string,
): Learned {
  const tz = safeTimeZone(timeZone);
  const today = dayNumber(now, tz);
  // Notes are not contact, and nothing dated after today has happened yet.
  const talks = input.touches
    .filter((t) => t.type !== "note")
    .map((t) => ({ ...t, day: dayNumber(t.at, tz) }))
    .filter((t) => t.day <= today);

  const recent = talks.filter((t) => today - t.day <= HISTORY_LOOKBACK_DAYS);
  const days = [...new Set(recent.map((t) => t.day))].sort((a, b) => a - b);
  const episodes = episodesOf(days);
  const used = episodes
    .slice(1)
    .map((e, i) => ({ days: e.first - episodes[i].last, closedOn: e.first }))
    .filter((g) => today - g.closedOn <= RHYTHM_WINDOW_DAYS)
    .slice(-MAX_GAPS);

  const editedOn = dayNumber(input.recordEditedAt, tz);
  const stageDay = input.lpStageSince && dayNumber(input.lpStageSince, tz);
  const deep = stageDay === null ? [] : talks.filter((t) => (t.type === "meeting" || t.type === "call") && t.day > stageDay);

  return {
    contactDays: days.length,
    rhythm: rhythmOf(used.map((g) => g.days), days, episodes.length, today),
    gapsSinceEdit: used.filter((g) => g.closedOn > editedOn).length,
    deepSinceStage: deep.length > 0 ? { count: deep.length, lastAt: deep.reduce((latest, t) => (t.at > latest ? t.at : latest), deep[0].at) } : null,
    lastTalkAt: recent.length > 0 ? recent.reduce((latest, t) => (t.at > latest ? t.at : latest), recent[0].at) : null,
  };
}
