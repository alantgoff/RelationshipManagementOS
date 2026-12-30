import { calendarDaysBetween, shortDay } from "@/domain/calendar-days";
import { CANDIDATE_STATE_LABELS, DEAL_STAGE_LABELS, OPEN_DEAL_STAGES, ROUND_LABELS, type CandidateState, type DealStage, type Round } from "@/domain/enums";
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
 * How long a deal has been at its stage, to follow the stage's name: "for 12
 * days", "since today", or "12 days ago" once it is settled. `days` are calendar
 * days in the owner's timezone.
 */
export function stageAge(stage: DealStage, days: number): string {
  if (SETTLED_STAGES.includes(stage)) return ago(days);
  return days === 0 ? "since today" : `for ${plural(days, "day")}`;
}

/**
 * Where a deal stands, in a line of its own: "Diligence for 12 days", "Passed
 * yesterday", and for one being tracked the day to check back. Null when the
 * clock is unknown.
 */
export function stageClock(stage: DealStage, days: number | null, revisitOn: string | null): string | null {
  if (stage === "tracking" && revisitOn) return `Check back ${shortDay(revisitOn)}`;
  return days == null ? null : `${DEAL_STAGE_LABELS[stage]} ${stageAge(stage, days)}`;
}

/** The step to show beside a deal. One about a schedule ("nothing needed", "decide how often") is left to the person's own page. */
export function dealNeed(step: NextStep | null): NextStep | null {
  return step && step.kind !== "all_good" && step.kind !== "set_cadence" ? step : null;
}

/** An ask's own place on its company's page. Links go to the ask that was tapped, not to the first of several. */
export const askAnchor = (askId: string) => `ask-${askId}`;
export const askHref = (companyId: string, askId: string) => `/companies/${companyId}#${askAnchor(askId)}`;

/** Where someone on an ask stands (spec 0008): "Introduced 3 days ago". An idea and a no fit carry no clock. */
export function candidateStanding(state: CandidateState, days: number): string {
  return state === "idea" || state === "no_fit" ? CANDIDATE_STATE_LABELS[state] : `${CANDIDATE_STATE_LABELS[state]} ${ago(days)}`;
}

/** Calendar days in the owner's timezone since `at`, never negative: a conversation dated ahead reads as today. */
export const daysSince = (at: Date, now: Date, tz: string): number => Math.max(0, calendarDaysBetween(at, now, tz));

/** When the owner last spoke with someone, on their own calendar: "last spoke 12 days ago", or "nothing logged yet". */
export function lastSpoke(at: Date | null, now: Date, tz: string): string {
  return at ? `last spoke ${ago(daysSince(at, now, tz))}` : "nothing logged yet";
}

/** The owner's calendar day a moment fell on, as "Mar 3, 2026". */
export function ownerDay(at: Date, tz: string): string {
  return new Date(`${localDate(at, tz)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** A link out to a company's site, whether or not the owner typed the scheme. */
export const siteHref = (domain: string) => (/^https?:\/\//i.test(domain) ? domain : `https://${domain}`);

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
