import { addDays } from "@/lib/time";

/**
 * What the due-date reader knows (spec 0005 §4): the phrases that name a day,
 * and the words around them that mean they name none. Pure and browser-safe.
 *
 * Most dates in a promise are reference dates (quarter-end financials, an
 * email, a meeting), and a promise dated wrongly hides both the promise and
 * the person. So every guard here errs towards reading nothing.
 */

/* ───────────── Words ───────────── */

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun";
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** Only an abbreviation takes a full stop: "Jan. 15" is a day, "catch up in March. 2 intros owed" is not. */
const MONTH_ABBREVIATED = "jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec";
const MONTH_WORD = new RegExp(`^(?:${MONTH})$`, "i");
/** "may" and "march" are verbs too ("Fund 3 may close"): a bare number before them is not a day. */
const MONTH_AND_VERB = /^(?:may|march)$/i;
const ORDINAL = "(?:st|nd|rd|th)";
const COUNT_WORD = "an?|one|two|three|four|five|six";
const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30 };
const MAX_DAYS_AHEAD = 365;

/** "today's meeting", "Friday's call", "June's CEOs": the day or month owns something, so it is not when the promise is due. */
const NOT_OWNING = String.raw`(?!['’]s)`;

/** After these a day looks back or is ruled out ("the deck from Friday", "what we discussed today", "not tomorrow"). */
const LOOKS_BACK = "from|since|of|about|earlier|not|discussed|mentioned|met|spoke|talked|called|emailed|saw";
/** A weekday is also not the deadline after these ("prep for Friday", "this past Saturday"); "at EOD" and "for tomorrow" still are. */
const NOT_A_DEADLINE = `${LOOKS_BACK}|last|past|for|at`;
/** One of these may stand between the look-back word and the weekday: "notes from our Tuesday call". */
const DETERMINER = "the|our|my|his|her|their|that";
/** "sat", "sun" and "wed" are words of their own: a short weekday counts only right after one of these. */
const BEFORE_SHORT_WEEKDAY = "by|on|this|before|until|till";
/** A weekday before one of these labels the thing ("the Friday call", "Black Friday numbers"). */
const EVENT = "call|meeting|dinner|lunch|coffee|session|sync|update|recap|numbers";

/** A bare "today" is usually when the conversation was ("great meeting today"); right after one of these it is the deadline. */
const BEFORE_TODAY = "by|before|until|till|due";
/** Ways of writing "by the end of the working day". */
const END_OF_DAY = String.raw`eod|close\s+of\s+business|end\s+of\s+day`;
/** "At the end of the day" is usually a figure of speech: with "the", it is a deadline only after one of these, or before a day. */
const END_OF_THE_DAY = String.raw`(?:the\s+)?end\s+of\s+the\s+day`;
const BEFORE_END_OF_THE_DAY = "by|before|until|till";
/** Either way of writing it, leading into the day it is the end of: "EOD Friday", "end of the day on Thursday". */
const END_OF_DAY_ON = String.raw`(?:${END_OF_DAY}|${END_OF_THE_DAY})\s+(?:on\s+)?`;

/** "check in a week before the close", "pencil in a day": the "in" belongs to the verb, not to a delay. */
const VERB_WITH_IN = "check|pencil|lock|fit|invested";
/** "3 days", "a week", "six months". The unit ends there: "3 day-care startups" is not a delay. */
const SPAN = String.raw`(?<n>\d+|${COUNT_WORD})\s+(?<unit>day|week|month)s?(?![-\w])`;

/** A month and day that describe something are its date, not a deadline: "the Sep 30 financials", "her Dec 14 email", "notes from Dec 3", "a Dec 26 close". */
const BEFORE_A_DATED_THING = "the|an?|from|since|of|about|dated|last|her|his|their|our|my";
/** A number after a month word is a count, a share or a time, not a day: "give June 2 weeks", "May 20% up", "June 3:30pm". */
const NOT_A_COUNT = String.raw`(?!\s*(?:%|x\b|:\d|(?:days?|weeks?|months?|years?|hours?|copies|people|times)\b))`;
/** Peeks at a year written after the day ("Jan 15, 2028") without making it part of the phrase. */
const YEAR_AHEAD = String.raw`(?=(?:,?\s+(?<year>20\d\d)\b)?)`;
/** "Jan 15", "Dec. 24", "January 15th". */
const MONTH_DAY = String.raw`(?<month>(?:${MONTH_ABBREVIATED})\.|(?:${MONTH})\b)\s+(?<day>\d{1,2})${ORDINAL}?\b${NOT_A_COUNT}${YEAR_AHEAD}`;
/** "15 January", "15th of January". */
const DAY_MONTH = String.raw`(?<day>\d{1,2})(?<ordinal>${ORDINAL})?\s+(?<of>of\s+)?(?<month>${MONTH})\b${NOT_OWNING}${YEAR_AHEAD}`;

/** A bare "12/24" or "the 15th" is as often a fraction or a floor: read only right after one of these, or after a weekday. */
const BEFORE_NUMBERS = "by|on|before|due|until";
/** "12/24", month first. Not a longer number, and not a share: "2/3 of the LPs", "1/2%", "3/4x". */
const M_D = String.raw`(?<m>\d{1,2})\/(?<d>\d{1,2})(?![\/\d]|\s*(?:%|x\b|of\b))`;
/** What an ordinal numbers when it is not a day of the month: "the 1st close", "the 3rd floor", "the 2nd tranche". */
const NUMBERED = "close|closing|floor|quarter|tranche|round|meeting|call|draft|version|time|half|week|month|year|point|anniversary";
/** "the 15th". */
const THE_NTH = String.raw`the\s+(?<nth>\d{1,2})${ORDINAL}\b(?!\s+(?:${NUMBERED})\b)`;

/* ───────────── Calendar ───────────── */

/** Monday = 0 … Sunday = 6. */
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const weekdayNamed = (word: string) => WEEKDAYS.indexOf(word.slice(0, 3).toLowerCase());
const monthNamed = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

/** YYYY-MM-DD when the day exists; "13/45" and Feb 30 do not. */
function realDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : null;
}

/**
 * A month-day that has passed this year is next year's only when that is this
 * close ("Jan 15" said in December). Further off it was a reference to the
 * past ("the Sep 30 financials") or a deadline typed late, and names no day.
 * So no reading is ever in doubt about its year.
 */
const NEXT_YEAR_WITHIN_DAYS = 120;

/** `month`/`day` in the year written with it; with none, this year if still to come, else next year's if near. */
function monthDay(today: string, month: number, day: number, writtenYear?: string): string | null {
  // A year written after the day names it, so nothing is guessed: any day still to come is read ("final close June 30, 2028").
  if (writtenYear) {
    const written = realDate(Number(writtenYear), month, day);
    return written && written >= today ? written : null;
  }
  const year = Number(today.slice(0, 4));
  const thisYear = realDate(year, month, day);
  const nextYear = realDate(year + 1, month, day);
  return thisYear && thisYear >= today ? thisYear : nextYear && nextYear <= addDays(today, NEXT_YEAR_WITHIN_DAYS) ? nextYear : null;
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

/** `day` of the month after today's, when that month has one. */
function dayNextMonth(today: string, day: number): string | null {
  const [year, month] = today.split("-").map(Number);
  const first = new Date(Date.UTC(year, month, 1));
  return realDate(first.getUTCFullYear(), first.getUTCMonth() + 1, day);
}

/** The weekday named, in the week after today's. */
const inNextWeek = (today: string, weekday: string) => addDays(today, 7 - weekdayOf(today) + weekdayNamed(weekday));
/** The first such weekday on or after today. */
const comingWeekday = (today: string, weekday: string) => addDays(today, (weekdayNamed(weekday) - weekdayOf(today) + 7) % 7);

/* ───────────── Rules ───────────── */

/** A match's named groups; one that took no part is undefined. */
type Groups = Record<string, string>;

export interface Rule {
  re: RegExp;
  /**
   * The day a match names, or null when it names none (a skipped weekday, no real date).
   * `after` is the text that follows the match. The words read are the group
   * named `phrase` when the pattern also takes in the word before them, else
   * the whole match; either way they end the match.
   */
  day: (g: Groups, today: string, after: string) => string | null;
  /** Used only when nothing else in the text names a day. */
  weak?: boolean;
  /** A match that names no day is hidden whole, so no shorter phrase inside it is read instead. */
  whole?: boolean;
}

const rule = (pattern: string, day: Rule["day"], kind: Pick<Rule, "weak" | "whole"> = {}): Rule => ({ re: new RegExp(pattern, "gi"), day, ...kind });

/** `(back)? ` before a phrase: the look-back word is captured so the rule can refuse the match, and a later phrase is still found. */
const AFTER_LOOK_BACK = String.raw`(?:\b(?<back>${LOOKS_BACK})\s+)?`;

/** "3 days", "a month" as days: a month is 30, and nothing beyond a year is a due date. */
function daysIn(g: Groups): number | null {
  const days = (COUNT[g.n.toLowerCase()] ?? Number(g.n)) * UNIT_DAYS[g.unit.toLowerCase()];
  return days <= MAX_DAYS_AHEAD ? days : null;
}

const monthAndDay: Rule["day"] = (g, today) => monthDay(today, monthNamed(g.month), Number(g.day), g.year);
/** "3 may", "2 march": the day needs an ordinal or "of" before a month that is also a verb. */
const dayThenMonth: Rule["day"] = (g, today, after) => (MONTH_AND_VERB.test(g.month) && !g.ordinal && !g.of ? null : monthAndDay(g, today, after));
const slashDate: Rule["day"] = (g, today) => monthDay(today, Number(g.m), Number(g.d));
const nthOfMonth: Rule["day"] = (g, today) => dayOfMonth(today, Number(g.nth));

/** A weekday, with what may lead into it, before the date it names: "Friday, ", "EOD next Tuesday ". */
const WEEKDAY_BEFORE_DATE = String.raw`(?:${END_OF_DAY_ON})?(?:(?:this|next)\s+)?(?:${WEEKDAY})\b,?\s+`;
/** "Friday, Jan 15", "EOD next Tuesday the 5th": the date is the day, whatever the weekday. */
const weekdayThen = (date: string) => String.raw`\b${WEEKDAY_BEFORE_DATE}(?:the\s+)?${date}`;

/** "Sun Valley", "Sunday Times", "Tuesday Capital": a capitalised word next makes the weekday part of a name. A month does not, nor does text in capitals. */
function startsAName(after: string): boolean {
  const next = /^\s+([A-Z][a-z]+)/.exec(after)?.[1];
  return next != null && !MONTH_WORD.test(next);
}

/** Spec 0005 §4, rules 1 to 8. */
export const RULES: Rule[] = [
  // 1. Today and tomorrow. A bare "today" is weak: it gives way to any other day in the text.
  rule(String.raw`\b(?:${END_OF_DAY})\b`, (_, today) => today),
  rule(String.raw`\b(?:${BEFORE_END_OF_THE_DAY})\s+(?<phrase>${END_OF_THE_DAY})\b`, (_, today) => today),
  rule(String.raw`\b(?:${BEFORE_TODAY})\s+(?<phrase>today|tonight)\b${NOT_OWNING}`, (_, today) => today),
  rule(String.raw`${AFTER_LOOK_BACK}\b(?<phrase>today|tonight)\b${NOT_OWNING}`, (g, today) => (g.back ? null : today), { weak: true }),
  rule(String.raw`${AFTER_LOOK_BACK}\b(?<phrase>tomorrow|tmrw)\b${NOT_OWNING}`, (g, today) => (g.back ? null : addDays(today, 1))),
  rule(String.raw`\b(?:the\s+)?day\s+after\s+(?:tomorrow|tmrw)\b${NOT_OWNING}`, (_, today) => addDays(today, 2)),
  // Two phrases that name one day together: the longer reading starts where the shorter would, so it wins.
  // "EOD Friday" is Friday, not today; "Friday next week" is next week's Friday, not the coming one.
  rule(String.raw`\b${END_OF_DAY_ON}(?:tomorrow|tmrw)\b`, (_, today) => addDays(today, 1)),
  rule(String.raw`\b${END_OF_DAY_ON}(?<next>next\s+)?(?<weekday>${WEEKDAY})\b`, (g, today) => (g.next ? inNextWeek(today, g.weekday) : comingWeekday(today, g.weekday))),
  rule(String.raw`\b(?:${END_OF_DAY_ON})?(?<weekday>${WEEKDAY})\s+(?:of\s+)?next\s+week\b`, (g, today) => inNextWeek(today, g.weekday)),
  rule(String.raw`\bnext\s+week\s+(?:on\s+)?(?<weekday>${WEEKDAY})\b`, (g, today) => inNextWeek(today, g.weekday)),
  // 2. "in 3 days", "a week from tomorrow".
  rule(String.raw`(?:\b(?<verb>${VERB_WITH_IN})\s+)?\b(?<phrase>in\s+${SPAN})`, (g, today) => {
    const days = g.verb ? null : daysIn(g);
    return days == null ? null : addDays(today, days);
  }),
  rule(
    String.raw`\b${SPAN}\s+from\s+(?<start>today|now|tomorrow|tmrw)\b`,
    (g, today) => {
      const days = daysIn(g);
      return days == null ? null : addDays(today, days + (/^tom|^tmrw/i.test(g.start) ? 1 : 0));
    },
    { whole: true },
  ),
  // 3. A week means its Friday; from Friday on, "this week" is today.
  rule(String.raw`\bnext\s+week\b`, (_, today) => addDays(today, 11 - weekdayOf(today))),
  rule(String.raw`\b(?:this\s+week|end\s+of\s+(?:the\s+)?week|eow)\b`, (_, today) => addDays(today, Math.max(4 - weekdayOf(today), 0))),
  // 4. A month means its last day, unless a day of it is named.
  rule(String.raw`\b(?:end\s+of\s+(?:the\s+)?month|eom)\b`, (_, today) => monthEnd(today, 0)),
  rule(String.raw`\bnext\s+month\b`, (_, today) => monthEnd(today, 1)),
  rule(String.raw`\b(?:${WEEKDAY_BEFORE_DATE})?the\s+(?<nth>\d{1,2})${ORDINAL}\s+of\s+next\s+month\b`, (g, today) => dayNextMonth(today, Number(g.nth)), { whole: true }),
  // 5. "next Friday" is the Friday of next week, not the coming one.
  rule(String.raw`\bnext\s+(?<weekday>${WEEKDAY})\b`, (g, today) => inNextWeek(today, g.weekday)),
  // 6. A weekday followed by the date it names is that date.
  rule(weekdayThen(MONTH_DAY), monthAndDay, { whole: true }),
  // After a weekday, "3 March" can only be a date.
  rule(weekdayThen(DAY_MONTH), monthAndDay, { whole: true }),
  rule(weekdayThen(M_D), slashDate, { whole: true }),
  rule(weekdayThen(THE_NTH), nthOfMonth, { whole: true }),
  // A weekday alone is the first one on or after today, unless it looks back, labels something or is part of a name.
  rule(
    String.raw`(?:\b(?:(?<back>${NOT_A_DEADLINE})\s+(?:(?:${DETERMINER})\s+)?|(?<lead>${BEFORE_SHORT_WEEKDAY})\s+))?\b(?<phrase>${WEEKDAY})\b(?!['’]s|\.[a-z]|\s+(?:${EVENT})s?\b)`,
    (g, today, after) => {
      // Every full name is longer than every short one.
      const short = g.phrase.length <= 5;
      if (g.back || (short && !g.lead) || startsAName(after)) return null;
      return comingWeekday(today, g.phrase);
    },
  ),
  // 7. "Jan 15", "15th of January"; "the" is taken in so the longer reading beats rule 8's "the 15th".
  rule(String.raw`(?:(?<back>\b(?:${BEFORE_A_DATED_THING})|['’]s)\s+)?\b(?<phrase>${MONTH_DAY})`, (g, today, after) => (g.back ? null : monthAndDay(g, today, after))),
  rule(
    String.raw`(?:\b(?<weekday>${WEEKDAY})\b,?\s+)?\b(?<phrase>(?:the\s+)?${DAY_MONTH})`,
    // Rule 6 has read the date after a weekday, so here it is not refused (and hidden) as a verb.
    (g, today, after) => (g.weekday ? monthAndDay : dayThenMonth)(g, today, after),
    { whole: true },
  ),
  // 8. "by 12/24" (US order), "by the 15th".
  rule(String.raw`\b(?:${BEFORE_NUMBERS})\s+(?<phrase>${M_D})`, slashDate),
  rule(String.raw`\b(?:${BEFORE_NUMBERS})\s+(?<phrase>${THE_NTH})`, nthOfMonth),
];

/**
 * Words that move a day in a way no rule reads. The phrase inside them names a
 * real day, but not the one meant, so the whole span is hidden before reading.
 */
export const UNREADABLE: RegExp[] = [
  // "first Monday of January", "last Friday in March", "second Tuesday of next month"
  String.raw`\b(?:first|second|third|fourth|last)\s+(?:${WEEKDAY})\s+(?:of|in)\b(?:\s+next\s+(?:week|month)\b)?`,
  // "the Friday after next", "the Monday after New Year's", "the Tuesday before the board meeting"
  String.raw`\b(?:${WEEKDAY})\s+after\s+next\b`,
  String.raw`\bthe\s+(?:${WEEKDAY})\s+(?:after|before)\b`,
  // "the week after next", "the week after"
  String.raw`\bweek\s+after\b(?:\s+next\b)?`,
  // "a week from Friday", "two weeks on Monday", "Friday week"
  String.raw`\b(?:\d+|${COUNT_WORD})\s+(?:day|week|month)s?\s+(?:from|on)\s+(?:(?:this|next)\s+)?(?:${WEEKDAY})\b`,
  String.raw`\b(?:${WEEKDAY})\s+week\b`,
  // "Monday or Tuesday", "Monday or Tuesday next week": two days are not one
  String.raw`\b(?:${WEEKDAY})\s+or\s+(?:${WEEKDAY})\b(?:\s+(?:of\s+)?next\s+week\b)?`,
  // "Friday last week"
  String.raw`\b(?:${WEEKDAY})\s+(?:of\s+)?last\s+week\b`,
  // "early next week", "start of next month", "earlier this week", "not this week"
  String.raw`\b(?:early|earlier|start\s+of|beginning\s+of|not)\s+(?:this|next)\s+(?:week|month)\b`,
  // Days with a name of their own
  String.raw`\b(?:black\s+friday|cyber\s+monday|good\s+friday|super\s+bowl\s+sunday|easter\s+(?:sunday|monday))\b`,
].map((pattern) => new RegExp(pattern, "gi"));
