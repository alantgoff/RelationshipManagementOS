import { suggestDueDate } from "@/domain/due-dates";
import { addDays } from "@/lib/time";
import { HAPPENED } from "./lexicon";
import type { WhenHit } from "./types";

/**
 * The day a conversation happened (spec 0006 section 1), and the day to check
 * back on a deal (section 6). Pure; `today` is YYYY-MM-DD where the owner is.
 */

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const FULL_DAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const SHORT_DAY = "mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec";
const COUNTS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, "a couple": 2, "a couple of": 2, "a few": 3,
};
const COUNT = String.raw`\d{1,3}|a\s+couple(?:\s+of)?|a\s+few|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve`;

const weekday = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

function realDate(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

/** `n` calendar months before `date`, clamped to the month's end. */
export function monthsBack(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(d, end))).toISOString().slice(0, 10);
}

/** The most recent such month and day on or before today. */
function recent(today: string, month: number, day: number, year?: number): string | null {
  if (year) return realDate(year, month, day);
  const y = Number(today.slice(0, 4));
  for (const back of [0, 1, 2, 3, 4]) {
    const d = realDate(y - back, month, day);
    if (d && d <= today) return d;
  }
  return null;
}

type Reading = { date: string; approx?: boolean } | null;
interface Rule {
  re: RegExp;
  read: (m: RegExpExecArray, today: string) => Reading;
}
const rule = (pattern: string, read: Rule["read"]): Rule => ({ re: new RegExp(pattern, "gi"), read });
const NOT_OWNING = String.raw`(?!['’]s|[-\w])`;

const lastDay = (today: string, name: string, strict: boolean) => {
  const back = (weekday(today) - DAYS.indexOf(name.slice(0, 3).toLowerCase()) + 7) % 7;
  return addDays(today, -(back === 0 && strict ? 7 : back));
};
const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

const PAST: Rule[] = [
  rule(String.raw`\b(?:the\s+)?day\s+before\s+yesterday\b`, (_, t) => ({ date: addDays(t, -2) })),
  rule(String.raw`\b(?:yesterday(?:\s+(?:morning|afternoon|evening))?|last\s+night)${NOT_OWNING}`, (_, t) => ({ date: addDays(t, -1) })),
  rule(String.raw`\b(?:(?:earlier\s+)?today|tonight|this\s+(?:morning|afternoon|evening))${NOT_OWNING}`, (_, t) => ({ date: t })),
  rule(String.raw`\b(?<n>${COUNT})\s+(?<unit>day|week|month)s?\s+ago\b`, (m, t) => {
    const word = m.groups!.n.toLowerCase().replace(/\s+/g, " ");
    const n = COUNTS[word] ?? Number(word);
    const unit = m.groups!.unit.toLowerCase();
    return { date: unit === "month" ? monthsBack(t, n) : addDays(t, -n * (unit === "week" ? 7 : 1)), approx: word === "a few" || word.startsWith("a couple") };
  }),
  rule(String.raw`\blast\s+week\b`, (_, t) => ({ date: addDays(t, -7), approx: true })),
  rule(String.raw`\blast\s+month\b`, (_, t) => ({ date: monthsBack(t, 1), approx: true })),
  rule(String.raw`\b(?:on\s+)?last\s+(?<d>${FULL_DAY}|${SHORT_DAY})${NOT_OWNING}`, (m, t) => ({ date: lastDay(t, m.groups!.d, true) })),
  rule(String.raw`\b(?:on\s+)?(?<mon>${MONTH})\.?\s+(?<d>\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(?<y>20\d\d))?\b(?!\s*(?:%|m\b|k\b|:\d))`, (m, t) => {
    const date = recent(t, monthOf(m.groups!.mon), Number(m.groups!.d), m.groups!.y ? Number(m.groups!.y) : undefined);
    return date ? { date } : null;
  }),
  rule(String.raw`\b(?:on\s+)?(?:the\s+)?(?<d>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?<mon>${MONTH})\b`, (m, t) => {
    const date = recent(t, monthOf(m.groups!.mon), Number(m.groups!.d));
    return date ? { date } : null;
  }),
  rule(String.raw`(?<![\d/$.])(?:\bon\s+)?\b(?<mon>\d{1,2})\/(?<d>\d{1,2})\b(?![\d/%])`, (m, t) => {
    const date = recent(t, Number(m.groups!.mon), Number(m.groups!.d));
    return date ? { date } : null;
  }),
  rule(String.raw`\b(?:(?:on|this)\s+)?(?<d>${FULL_DAY})${NOT_OWNING}(?!\s+(?:deck|memo|numbers|board))`, (m, t) => ({ date: lastDay(t, m.groups!.d, false) })),
  rule(String.raw`\b(?:on|this)\s+(?<d>${SHORT_DAY})${NOT_OWNING}`, (m, t) => ({ date: lastDay(t, m.groups!.d, false) })),
];

/** Words that put a day ahead, so that a due-date reading of the clause is the day meant. */
const AHEAD = String.raw`\b(?:tomorrow|tmrw|day\s+after\s+tomorrow|next\s+(?:week|month|${FULL_DAY}|${SHORT_DAY})|in\s+(?:${COUNT})\s+(?:day|week|month)s?|(?:day|week|month)s?\s+from\s+(?:now|today|tomorrow))\b(?!['’]s)`;
/** A date just ahead that would otherwise read as most of a year ago. */
const LONG_AGO_DAYS = 300;

export function whenHappened(text: string, today: string): WhenHit | null {
  let best: (WhenHit & { strong: boolean }) | null = null;
  for (const { re, read } of PAST) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const day = read(m, today);
      if (!day) continue;
      const found = { ...hit(text, m[0], day.date, day.approx ?? false, day.date > today, m.index), strong: true };
      if (!best || found.span.start < best.span.start || (found.span.start === best.span.start && found.phrase.length > best.phrase.length)) best = found;
    }
  }
  if (new RegExp(AHEAD, "i").test(text)) {
    const due = suggestDueDate(text, today);
    // "Text from Dana today: raising next month" happened today; "lunch next Tuesday" did not happen on a Tuesday.
    const ahead = due && due.date > today ? hit(text, due.phrase, due.date, false, true) : null;
    if (ahead && !(best && best.span.end <= ahead.span.start)) return ahead;
  }
  if (!best) return null;
  // "Lunch with Dana on Jan 5", said in December, is the one coming: nothing says it happened.
  if (!best.future && best.date < addDays(today, -LONG_AGO_DAYS) && !HAPPENED.test(text)) {
    const due = suggestDueDate(text, today);
    if (due) return hit(text, due.phrase, due.date, false, true);
  }
  return { date: best.date, phrase: best.phrase, span: best.span, approx: best.approx, future: best.future };
}

function hit(text: string, phrase: string, date: string, approx: boolean, future: boolean, at = text.indexOf(phrase)): WhenHit {
  return { date, phrase, span: { start: at, end: at + phrase.length }, approx, future };
}

/**
 * The day to check back. A month with no day means its first day ("in March"
 * is March 1, the next one to come); anything else is read as a due date.
 */
export function checkBackDay(text: string, today: string): { date: string; phrase: string } | null {
  const [y, m] = today.split("-").map(Number);
  const next = /\bnext\s+month\b/i.exec(text);
  if (next) return { date: realDate(m === 12 ? y + 1 : y, (m % 12) + 1, 1)!, phrase: next[0] };
  const due = suggestDueDate(text, today);
  if (due) return due;
  const month = new RegExp(String.raw`\b(?:in|early|by|around|come|next)\s+(?<mon>${MONTH})\b(?!\s+\d{1,2}\b(?!\d))(?:,?\s+(?<y>20\d\d)\b)?`, "i").exec(text);
  if (!month) return null;
  const at = monthOf(month.groups!.mon);
  const date = realDate(month.groups!.y ? Number(month.groups!.y) : at <= m ? y + 1 : y, at, 1)!;
  return date > today ? { date, phrase: month[0] } : null;
}

/** The text with one phrase taken out, and the word that led into it. */
export function without(text: string, phrase: string | undefined): string {
  if (!phrase) return text;
  const at = text.toLowerCase().indexOf(phrase.toLowerCase());
  if (at < 0) return text;
  const before = text.slice(0, at).replace(/(?:[\s,]+(?:by|on|before|until|due|at|around|from|for))?[\s,]*$/i, "");
  const after = text.slice(at + phrase.length);
  return /^\s*[,.;:!?)]/.test(after) || !before ? `${before}${after}` : `${before}${after ? ` ${after.trimStart()}` : ""}`;
}
