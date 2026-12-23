import { calendarDaysBetween, shortDay } from "@/domain/calendar-days";
import { DEAL_STAGE_LABELS, OPEN_DEAL_STAGES, ROUND_LABELS, type DealStage, type Round } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import { ago, plural } from "@/domain/phrases";
import { localDate } from "@/lib/time";

/**
 * How a deal reads on a page (spec 0007 section 4). Plain functions, so server
 * pages and client controls word a stage, a clock and an amount the same way.
 */

/** Stages in the order the Deals page and every stage picker list them: being worked, parked, then settled. */
export const BOARD_STAGES: readonly DealStage[] = [...OPEN_DEAL_STAGES, "tracking", "won", "passed", "lost"];

/** Where a deal rests once it is decided. */
export const SETTLED_STAGES: readonly DealStage[] = ["won", "passed", "lost"];

/** "Seed · Fintech", leaving out whatever is not known. */
export function roundAndSector(c: { round: Round | null; sector: string | null }): string {
  return [c.round && ROUND_LABELS[c.round], c.sector?.trim()].filter(Boolean).join(" · ");
}

/**
 * How long a deal has sat where it is: "12 days at Diligence", "Check back Mar
 * 3", "Passed yesterday". `days` are calendar days in the owner's timezone;
 * null when the clock is unknown.
 */
export function stageClock(stage: DealStage, days: number | null, revisitOn: string | null): string | null {
  if (stage === "tracking" && revisitOn) return `Check back ${shortDay(revisitOn)}`;
  if (days == null) return null;
  const label = DEAL_STAGE_LABELS[stage];
  if (SETTLED_STAGES.includes(stage)) return `${label} ${ago(days)}`;
  return days === 0 ? `${label} since today` : `${plural(days, "day")} at ${label}`;
}

/** The step to show beside a deal. One about a schedule ("nothing needed", "decide how often") is left to the person's own page. */
export function dealNeed(step: NextStep | null): NextStep | null {
  return step && step.kind !== "all_good" && step.kind !== "set_cadence" ? step : null;
}

/** Calendar days in the owner's timezone since `at`, never negative: a conversation dated ahead reads as today. */
export const daysSince = (at: Date, now: Date, tz: string): number => Math.max(0, calendarDaysBetween(at, now, tz));

/** When the owner last spoke with someone, on their own calendar: "today", "12 days ago", "never". */
export function lastSpoke(at: Date | null, now: Date, tz: string): string {
  return at ? ago(daysSince(at, now, tz)) : "never";
}

/** The owner's calendar day a moment fell on, as "Mar 3, 2026". */
export function ownerDay(at: Date, tz: string): string {
  return new Date(`${localDate(at, tz)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Whole dollars as an investor says them: "$3M", "$750k", "$1.25B". */
export function usd(n: number): string {
  const short = (value: number, unit: string) => `$${+value.toFixed(2)}${unit}`;
  if (n >= 1_000_000_000) return short(n / 1_000_000_000, "B");
  if (n >= 1_000_000) return short(n / 1_000_000, "M");
  if (n >= 1_000) return short(n / 1_000, "k");
  return `$${n}`;
}

const UNITS: Record<string, number> = { k: 1_000, m: 1_000_000, b: 1_000_000_000 };

/**
 * An amount as typed ("3M", "$750k", "2,500,000") in whole dollars. Null for
 * nothing typed; undefined when it cannot be read.
 */
export function parseUsd(text: string): number | null | undefined {
  const typed = text.replace(/[$,\s]/g, "").toLowerCase();
  if (typed === "") return null;
  const m = /^(\d+(?:\.\d+)?)([kmb])?$/.exec(typed);
  if (!m) return undefined;
  const dollars = Math.round(Number(m[1]) * (m[2] ? UNITS[m[2]] : 1));
  return Number.isSafeInteger(dollars) ? dollars : undefined;
}
