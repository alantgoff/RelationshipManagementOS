import type { Span } from "./types";

/** Small text helpers shared by the reader's modules. */

export interface Word extends Span {
  text: string;
  /** Lower case, without a trailing 's. */
  key: string;
  capital: boolean;
}

const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}&]*(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

export function wordsOf(text: string): Word[] {
  return [...text.matchAll(WORD)].map((m) => {
    const own = /['’]s$/i.test(m[0]);
    const t = own ? m[0].slice(0, -2) : m[0];
    return { text: t, key: t.toLowerCase(), capital: /^\p{Lu}/u.test(t), start: m.index, end: m.index + t.length };
  });
}

/** One letter added, dropped, changed or two neighbours swapped. */
export function oneEditAway(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  if (x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1)) return true;
  return x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2);
}

export const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
export const upperFirst = (s: string) => s.replace(/^\s*\p{Ll}/u, (c) => c.toUpperCase());
/** Nothing but spaces between two words, so they can be one name. */
export const adjacent = (text: string, a: Span, b: Span) => /^ +$/.test(text.slice(a.end, b.start));
/** Only the first word of a sentence is capitalised, or none is: capitals say nothing about names. */
export function allLowerCase(text: string): boolean {
  return !wordsOf(text).some((w) => w.capital && w.text !== "I" && !/^i['’]/i.test(w.text) && !/(?:^|[.!?;\n]\s*)$/.test(text.slice(0, w.start)));
}
