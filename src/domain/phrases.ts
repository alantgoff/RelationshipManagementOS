/** Small wording helpers shared by the decision model and what it learns from history (specs 0004, 0005). */

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ago(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

export function gap(days: number): string {
  if (days >= 365) return "over a year";
  if (days >= 60) return `about ${Math.round(days / 30)} months`;
  return plural(days, "day");
}

/** A schedule the owner set, exactly as they set it. */
export function every(cadence: number): string {
  if (cadence === 1) return "every day";
  if (cadence === 7) return "every week";
  if (cadence === 14) return "every 2 weeks";
  if (cadence === 30) return "every month";
  return `every ${cadence} days`;
}

/** A learned rhythm, rounded to words a person would use. */
export function aboutEvery(days: number): string {
  if (days < 5) return "every few days";
  if (days < 10) return "about every week";
  if (days < 18) return "about every 2 weeks";
  if (days < 25) return "about every 3 weeks";
  if (days < 38) return "about every month";
  if (days < 53) return "about every 6 weeks";
  if (days < 76) return "about every 2 months";
  if (days < 106) return "about every 3 months";
  if (days < 151) return "about every 4 months";
  return "about every 6 months";
}

const EVERY_WORDS: Record<number, string> = {
  7: "every week",
  14: "every 2 weeks",
  21: "every 3 weeks",
  30: "every month",
  45: "every 6 weeks",
  60: "every 2 months",
  90: "every 3 months",
  120: "every 4 months",
  180: "every 6 months",
};

/** A suggested schedule, in words ("every 6 weeks"). */
export function everyWords(days: number): string {
  return EVERY_WORDS[days] ?? `every ${days} days`;
}
