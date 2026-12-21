import { localDate, safeTimeZone } from "@/lib/time";
import { suggestedCadence } from "./history";
import type { ContactSnapshot, NextStep } from "./next-steps";
import { aboutEvery, every, everyWords, gap } from "./phrases";

/**
 * What a learned rhythm changes about the next step (spec 0005 §2): a schedule
 * the log says is too tight, someone quietly slipping, and a schedule worth
 * suggesting. Pure. The decision model decides whether these apply at all
 * (never over a raise step or a pending intro) and passes in the reach-out
 * wording, so role and stage wording stay in next-steps.ts.
 */

/** A rhythm is live while the gap since the last contact is at most this many times it. */
const LIVE_FACTOR = 4;
/** A schedule is stretched when the two of them really talk this many times less often than it asks. */
const STRETCH_FACTOR = 1.5;
/** Shorter rhythms are too noisy to call a couple of missed beats slipping. */
const SLIPPING_MIN_RHYTHM = 10;

/** How a reach-out to this contact is worded, and what their deal-source rating adds to its score. */
export interface ReachOutWording {
  title: string;
  generic: boolean;
  quality: number;
}

/**
 * The owner already has a plan for this person: an open reminder dated today
 * or later (snoozes applied), or an open promise due today or later.
 */
export function hasPlan(c: ContactSnapshot, now: Date, timeZone: string): boolean {
  const tz = safeTimeZone(timeZone);
  const today = localDate(now, tz);
  const ahead = (d: Date | null) => d != null && localDate(d, tz) >= today;
  return c.openReminders.some((r) => ahead(r.dueAt)) || c.openFollowUps.some((fu) => ahead(fu.dueAt));
}

/**
 * The rhythm to act on, in days, or null. It must be live, and trusted: a
 * record the owner just edited isn't second-guessed from older history, so a
 * set schedule needs two gaps since the edit and no schedule needs one.
 */
export function trustedRhythm(c: ContactSnapshot, since: number | null): number | null {
  const learned = c.learned;
  const rhythm = learned?.rhythm?.days;
  if (!learned || !rhythm || since == null || since > LIVE_FACTOR * rhythm) return null;
  return learned.gapsSinceEdit >= (c.cadenceDays ? 2 : 1) ? rhythm : null;
}

const note = (rhythm: number) => `You two usually talk ${aboutEvery(rhythm)}.`;
const schedule = (days: number) => ({ days, label: everyWords(days) });

/** Offered beside a stretched reach-out: the schedule the log supports. Only ever loosens. */
export function fitCadence(cadenceDays: number, rhythm: number): NextStep | null {
  const suggested = suggestedCadence(rhythm, true);
  if (suggested == null || suggested <= cadenceDays) return null;
  return {
    kind: "fit_cadence",
    title: `Change the schedule to ${everyWords(suggested)}`,
    why: "That's closer to how often you two actually talk.",
    urgency: "later",
    score: 8,
    suggestedCadence: schedule(suggested),
    learned: true,
    learnedNote: note(rhythm),
  };
}

/** Due or cold by a schedule much tighter than the rhythm: the reach-out is paced by the rhythm instead. */
function stretched(c: ContactSnapshot, since: number, rhythm: number, reach: ReachOutWording, custom: boolean): NextStep[] {
  const cadence = c.cadenceDays;
  if (!cadence || (c.health !== "due" && c.health !== "cold") || rhythm < STRETCH_FACTOR * cadence) return [];
  const [score, urgency]: [number, NextStep["urgency"]] =
    since <= rhythm ? [36, "later"] : since <= 1.5 * rhythm ? [40, "soon"] : [50 + Math.min(Math.round((since / rhythm - 1) * 10), 20), "now"];
  const reachOut: NextStep = {
    kind: "reach_out",
    title: reach.title,
    why: `It's been ${gap(since)}. You aim for ${every(cadence)}, but you two usually talk ${aboutEvery(rhythm)}.`,
    urgency,
    score: score + reach.quality,
    generic: reach.generic,
    learned: true,
    learnedNote: note(rhythm),
  };
  const fit = custom ? fitCadence(cadence, rhythm) : null;
  return fit ? [reachOut, fit] : [reachOut];
}

/** Fine by the schedule (or with none), yet two beats of the rhythm have gone by and nothing is planned. */
function slipping(c: ContactSnapshot, since: number, rhythm: number, reach: ReachOutWording, now: Date, timeZone: string): NextStep[] {
  if (c.health !== "fresh" && c.health !== "warm" && c.health !== "no_cadence") return [];
  if (rhythm < SLIPPING_MIN_RHYTHM || since < Math.max(2 * rhythm, rhythm + 14) || since > 3 * rhythm) return [];
  if (hasPlan(c, now, timeZone)) return [];
  return [
    {
      kind: "slipping",
      title: reach.title,
      why: `It's been ${gap(since)}; you two usually talk ${aboutEvery(rhythm)}.`,
      urgency: "soon",
      score: 46 + Math.min(Math.round((since / rhythm - 2) * 4), 8) + reach.quality,
      generic: reach.generic,
      learned: true,
      learnedNote: note(rhythm),
    },
  ];
}

/**
 * The steps a trusted rhythm puts in place of the schedule's own reach-out or
 * "nothing needed". Empty when the schedule's rules stand.
 */
export function rhythmSteps(
  c: ContactSnapshot,
  since: number,
  rhythm: number,
  reach: ReachOutWording,
  o: { customCadence: boolean; now: Date; timeZone: string },
): NextStep[] {
  const steps = stretched(c, since, rhythm, reach, o.customCadence);
  return steps.length > 0 ? steps : slipping(c, since, rhythm, reach, o.now, o.timeZone);
}

/**
 * For someone with no schedule: the one the log supports, as wording for the
 * "set a schedule" step. Null when the ladder has nothing that loose.
 */
export function suggestedSchedule(rhythm: number, custom: boolean): Pick<NextStep, "title" | "why" | "suggestedCadence" | "learned" | "learnedNote"> | null {
  const suggested = suggestedCadence(rhythm, custom);
  if (suggested == null) return null;
  return {
    title: `Keep in touch ${everyWords(suggested)}`,
    why: `No schedule set; you two usually talk ${aboutEvery(rhythm)}.`,
    suggestedCadence: schedule(suggested),
    learned: true,
    learnedNote: note(rhythm),
  };
}
