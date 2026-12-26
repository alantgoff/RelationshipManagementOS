import { addDays } from "@/lib/time";
import { RULES, UNREADABLE, type Rule } from "./due-date-rules";

/**
 * Reads the day out of a promise ("send the deck by Friday") so the owner
 * doesn't have to pick it (spec 0005 §4). Pure and browser-safe: `today` is a
 * YYYY-MM-DD, the day the words were said. It never invents a date: where the
 * words could mean another day, or no day, it reads nothing.
 */

export interface DueSuggestion {
  /** YYYY-MM-DD, on or after the `today` it was read from. */
  date: string;
  /** The words the date was read from, as written. */
  phrase: string;
}

type Found = DueSuggestion & { at: number; weak: boolean };

/** What a hidden span is filled with: neither a letter nor a space, so no phrase can be read in it or across it. */
const HIDDEN = "\u0000";

const dayOf = (rule: Rule, m: RegExpExecArray, text: string, today: string) => rule.day(m.groups ?? {}, today, text.slice(m.index + m[0].length));

/** The text with every span no rule may read in part hidden, at the same length, so positions hold. */
function hideUnreadable(text: string, today: string): string {
  const chars = text.split("");
  const hide = (m: RegExpExecArray) => chars.fill(HIDDEN, m.index, m.index + m[0].length);
  for (const re of UNREADABLE) for (const m of text.matchAll(re)) hide(m);
  for (const rule of RULES) {
    if (!rule.whole) continue;
    for (const m of text.matchAll(rule.re)) if (!dayOf(rule, m, text, today)) hide(m);
  }
  return chars.join("");
}

/** A rule's first match that names a day; its later matches only start later. */
function firstFound(rule: Rule, text: string, today: string): Found | null {
  for (const m of text.matchAll(rule.re)) {
    const date = dayOf(rule, m, text, today);
    const phrase = m.groups?.phrase ?? m[0];
    if (date) return { date, phrase, at: m.index + m[0].length - phrase.length, weak: rule.weak ?? false };
  }
  return null;
}

/** A bare "today" gives way to any other phrase. Otherwise the earliest phrase wins, the longest at the same place. */
const beats = (a: Found, b: Found) => (a.weak !== b.weak ? b.weak : a.at !== b.at ? a.at < b.at : a.phrase.length > b.phrase.length);

export function suggestDueDate(text: string, today: string): DueSuggestion | null {
  const readable = hideUnreadable(text, today);
  let best: Found | null = null;
  for (const rule of RULES) {
    const found = firstFound(rule, readable, today);
    if (found && (!best || beats(found, best))) best = found;
  }
  return best && { date: best.date, phrase: best.phrase };
}

/**
 * "Fri, Dec 25": a date read from words is told back with its weekday, so a
 * wrong reading is easy to spot. The year is added only when the date is a year
 * or more after `from`, the day the words were said: until then the month and
 * day can only mean the next such day.
 */
export function dayLabel(date: string, from?: string): string {
  const far = from != null && date >= addDays(from, 365);
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: far ? "numeric" : undefined, timeZone: "UTC" });
}

/** "Due Fri, Dec 25 (from 'Friday')". */
export function dueDateHint(s: DueSuggestion, from?: string): string {
  return `Due ${dayLabel(s.date, from)} (from '${s.phrase}')`;
}
