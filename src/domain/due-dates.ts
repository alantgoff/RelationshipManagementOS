import { addDays } from "@/lib/time";

/**
 * Reads the day out of a promise ("send the deck by Friday") so the owner
 * doesn't have to pick it (spec 0005 §4). Pure and browser-safe: `today` is a
 * YYYY-MM-DD in the owner's zone. It never invents a date.
 */

export interface DueSuggestion {
  /** YYYY-MM-DD, today or later. */
  date: string;
  /** The words the date was read from, as written. */
  phrase: string;
}

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun";
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const ORDINAL = "(?:st|nd|rd|th)";

/** After these a weekday looks back or names something else ("the deck from Friday"). */
const NOT_A_DEADLINE = ["last", "from", "since", "for", "of", "about", "at"];
/** "sat", "sun" and "wed" are words of their own: a short weekday counts only right after one of these. */
const BEFORE_SHORT_WEEKDAY = ["by", "on", "this", "before", "until", "till"];
/** A bare "12/24" or "the 15th" is as often a fraction or a floor: read only right after one of these. */
const BEFORE_NUMBERS = "by|on|before|due|until";
/** Peeks at a year written after the day ("Jan 15, 2028") without making it part of the phrase. */
const YEAR_AHEAD = String.raw`(?=(?:,?\s+(20\d\d)\b)?)`;

/** Ways of writing "by the end of the working day". */
const END_OF_DAY = String.raw`eod|close\s+of\s+business|end\s+of\s+day`;
/** "At the end of the day" is usually a figure of speech: with "the", it is a deadline only after one of these, or before a day. */
const END_OF_THE_DAY = String.raw`(?:the\s+)?end\s+of\s+the\s+day`;
const BEFORE_END_OF_THE_DAY = "by|before|until|till";

const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30 };
const MAX_DAYS_AHEAD = 365;

/** Monday = 0 … Sunday = 6. */
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const weekdayNamed = (word: string) => WEEKDAYS.indexOf(word.slice(0, 3).toLowerCase());
const monthNamed = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

/** YYYY-MM-DD when the day exists; "13/45" and Feb 30 do not. */
function realDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : null;
}

/** `month`/`day` this year, or next year once it has passed. */
function monthDay(today: string, month: number, day: number, writtenYear?: string): string | null {
  const year = Number(today.slice(0, 4));
  const thisYear = realDate(year, month, day);
  const date = thisYear && thisYear >= today ? thisYear : realDate(year + 1, month, day);
  // A year written after the day has to agree, or the date would be invented.
  return date && writtenYear && !date.startsWith(writtenYear) ? null : date;
}

/** The first `day` of a month on or after today. */
function dayOfMonth(today: string, day: number): string | null {
  const [year, month] = today.split("-").map(Number);
  // No two months running lack the same day, so the third try is the last that can matter.
  for (let ahead = 0; ahead < 3; ahead++) {
    const d = new Date(Date.UTC(year, month - 1 + ahead, day));
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDate() === day && date >= today) return date;
  }
  return null;
}

/** The last day of the month `ahead` months after today's. */
function monthEnd(today: string, ahead: number): string {
  const [year, month] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month + ahead, 0)).toISOString().slice(0, 10);
}

interface Rule {
  re: RegExp;
  /** The day a match names, or null when it names none (a skipped weekday, no real date). */
  day: (m: RegExpExecArray, today: string) => string | null;
  /** The capture group holding the phrase, when the pattern also reads the word before it; 0 is the whole match. */
  phrase: number;
}

const when = (pattern: string, day: Rule["day"], phrase = 0): Rule => ({ re: new RegExp(pattern, "gi"), day, phrase });

/** The weekday named, in the week after today's. */
const inNextWeek = (today: string, weekday: string) => addDays(today, 7 - weekdayOf(today) + weekdayNamed(weekday));
/** The first such weekday on or after today. */
const comingWeekday = (today: string, weekday: string) => addDays(today, (weekdayNamed(weekday) - weekdayOf(today) + 7) % 7);

/** Spec 0005 §4, rules 1 to 8. A phrase always ends its match. */
const RULES: Rule[] = [
  // 1. Today and tomorrow.
  when(String.raw`\b(?:today|tonight|${END_OF_DAY})\b`, (_, today) => today),
  when(String.raw`\b(?:${BEFORE_END_OF_THE_DAY})\s+(${END_OF_THE_DAY})\b`, (_, today) => today, 1),
  when(String.raw`\b(?:tomorrow|tmrw)\b`, (_, today) => addDays(today, 1)),
  // Two phrases that name one day together: the longer reading starts where the shorter would, so it wins.
  // "EOD Friday" is Friday, not today; "Friday next week" is next week's Friday, not the coming one.
  when(String.raw`\b(?:${END_OF_DAY}|${END_OF_THE_DAY})\s+(?:on\s+)?(?:tomorrow|tmrw)\b`, (_, today) => addDays(today, 1)),
  when(String.raw`\b(?:${END_OF_DAY}|${END_OF_THE_DAY})\s+(?:on\s+)?(next\s+)?(${WEEKDAY})\b`, (m, today) => (m[1] ? inNextWeek(today, m[2]) : comingWeekday(today, m[2]))),
  when(String.raw`\b(${WEEKDAY})\s+(?:of\s+)?next\s+week\b`, (m, today) => inNextWeek(today, m[1])),
  when(String.raw`\bnext\s+week\s+(?:on\s+)?(${WEEKDAY})\b`, (m, today) => inNextWeek(today, m[1])),
  // 2. "in 3 days", "in a month": a month is 30 days, and nothing beyond a year is a due date.
  when(String.raw`\bin\s+(\d{1,3}|an?|one|two|three|four|five|six)\s+(day|week|month)s?\b`, (m, today) => {
    const days = (COUNT[m[1].toLowerCase()] ?? Number(m[1])) * UNIT_DAYS[m[2].toLowerCase()];
    return days <= MAX_DAYS_AHEAD ? addDays(today, days) : null;
  }),
  // 3. A week means its Friday; from Friday on, "this week" is today.
  when(String.raw`\bnext\s+week\b`, (_, today) => addDays(today, 11 - weekdayOf(today))),
  when(String.raw`\b(?:this\s+week|end\s+of\s+(?:the\s+)?week|eow)\b`, (_, today) => addDays(today, Math.max(4 - weekdayOf(today), 0))),
  // 4. A month means its last day.
  when(String.raw`\b(?:end\s+of\s+(?:the\s+)?month|eom)\b`, (_, today) => monthEnd(today, 0)),
  when(String.raw`\bnext\s+month\b`, (_, today) => monthEnd(today, 1)),
  // 5. "next Friday" is the Friday of next week, not the coming one.
  when(String.raw`\bnext\s+(${WEEKDAY})\b`, (m, today) => inNextWeek(today, m[1])),
  // 6. A weekday alone is the first one on or after today.
  when(
    String.raw`(?:\b(${[...NOT_A_DEADLINE, ...BEFORE_SHORT_WEEKDAY].join("|")})\s+)?\b(${WEEKDAY})\b(?!['’]s)`,
    (m, today) => {
      const before = m[1]?.toLowerCase();
      // Every full name is longer than every short one.
      const short = m[2].length <= 5;
      if (before ? NOT_A_DEADLINE.includes(before) : short) return null;
      return comingWeekday(today, m[2]);
    },
    2,
  ),
  // 7. "Jan 15", "15th of January"; "the" is taken in so the longer reading beats rule 8's "the 15th".
  when(String.raw`\b(${MONTH})\b\.?\s+(\d{1,2})${ORDINAL}?\b${YEAR_AHEAD}`, (m, today) => monthDay(today, monthNamed(m[1]), Number(m[2]), m[3])),
  when(String.raw`\b(?:the\s+)?(\d{1,2})${ORDINAL}?\s+(?:of\s+)?(${MONTH})\b${YEAR_AHEAD}`, (m, today) => monthDay(today, monthNamed(m[2]), Number(m[1]), m[3])),
  // 8. "by 12/24" (US order), "by the 15th".
  when(String.raw`\b(?:${BEFORE_NUMBERS})\s+((\d{1,2})\/(\d{1,2}))(?![\/\d])`, (m, today) => monthDay(today, Number(m[2]), Number(m[3])), 1),
  when(String.raw`\b(?:${BEFORE_NUMBERS})\s+(the\s+(\d{1,2})${ORDINAL})\b`, (m, today) => dayOfMonth(today, Number(m[2])), 1),
];

type Found = DueSuggestion & { at: number };

/** A rule's first match that names a day; its later matches only start later. */
function firstFound(rule: Rule, text: string, today: string): Found | null {
  for (const m of text.matchAll(rule.re)) {
    const date = rule.day(m, today);
    const phrase = m[rule.phrase];
    if (date) return { date, phrase, at: m.index + m[0].length - phrase.length };
  }
  return null;
}

export function suggestDueDate(text: string, today: string): DueSuggestion | null {
  let best: Found | null = null;
  for (const rule of RULES) {
    const found = firstFound(rule, text, today);
    // The earliest phrase wins, the longest at the same place.
    if (found && (!best || found.at < best.at || (found.at === best.at && found.phrase.length > best.phrase.length))) best = found;
  }
  return best && { date: best.date, phrase: best.phrase };
}

/** "Due Fri, Dec 25 (from 'Friday')" */
export function dueDateHint(s: DueSuggestion): string {
  const label = new Date(`${s.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  return `Due ${label} (from '${s.phrase}')`;
}
