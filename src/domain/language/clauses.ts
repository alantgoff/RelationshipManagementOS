import { ACTION, NOUN_NEXT } from "./lexicon";
import type { Span } from "./types";

/**
 * Splits what the owner wrote into clauses (spec 0006 section 1). It works on
 * text where names have been replaced by marks of the same length, so a name is
 * recognised without knowing whose it is and positions still hold.
 */

/** A name's mark: one private-use character for each person or company, repeated for the length of the name. */
export const PERSON = "[\\uE000-\\uE7FF]+";
export const COMPANY = "[\\uE800-\\uEFFF]+";
export const personMark = (n: number) => String.fromCharCode(0xe000 + n);
export const companyMark = (n: number) => String.fromCharCode(0xe800 + n);
const WHO = String.raw`(?:${PERSON}|${COMPANY}|[A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+){0,2}|he|she|they)`;

const VERB = String.raw`(?:will|['’]ll|said|says|promised|is\s+going\s+to|are\s+going\s+to|introduced|intro['’]?d|connected|put\s+(?:me|us)|sent\s+(?:me|us)|went\s+with|signed\s+our|is\s+(?:raising|too\s+early)|are\s+raising)\b`;

/** What may open a clause of its own after a comma or an "and". */
const OPENERS = [
  String.raw`(?:i['’]ll|we['’]ll|i\s+(?:will|need\s+to|owe|promised)|need\s+to|owe\b|to\s?do\b)`,
  String.raw`remind\s+me|reminder\b|remember\b|note\s+that|fyi\b`,
  String.raw`(?:${ACTION})\b(?!['’])${NOUN_NEXT}`,
  String.raw`look\s+again\b`,
  String.raw`${WHO}(?:\s+(?:at|from)\s+${COMPANY})?\s*${VERB}`,
  String.raw`i\s+(?:introduced|intro['’]?d|connected|met|called|emailed|texted|sent|had|saw)\b`,
  String.raw`(?:sent|emailed|shared|forwarded|paid|signed|booked|scheduled)\s+\S`,
  String.raw`(?:called|texted|met|pinged|saw)\s+(?:${PERSON}|[A-Z]|him\b|her\b|them\b)`,
  String.raw`(?:spoke|talked)\s+(?:to|with)\s+(?:${PERSON}|[A-Z]|him\b|her\b|them\b)`,
  String.raw`(?:call|coffee|lunch|dinner|breakfast|drinks|email|text|meeting)\s+(?:with|from)\s+(?:${PERSON}|[A-Z])`,
  String.raw`intro\s+(?:from|via|by|through)\b`,
  String.raw`(?:we['’]?(?:re|ve)?\s+|i['’]?(?:m|ve)?\s+)?(?:pass(?:ed|ing)\s+on|mov(?:e|ed|ing)\s+${COMPANY}|tak(?:ing|en)\s+${COMPANY}|took\s+${COMPANY}|(?:tracking|parking|parked)\s+${COMPANY}|invested\s+in|lost\s+${COMPANY}|started\s+diligence|term\s+sheet)`,
  String.raw`(?:it['’]s\s+|they['’]re\s+|still\s+)?too\s+early\b`,
].map((p) => `(?:${p})`);
const OPENS = new RegExp(String.raw`^(?:${OPENERS.join("|")})`);
/** The same in any case, where a capital no longer says that a word is a name. */
const OPENS_ANY_CASE = new RegExp(OPENS.source.replaceAll("[A-Z]", "(?!)"), "i");
const opens = (rest: string) => OPENS.test(rest) || OPENS_ANY_CASE.test(rest);

const ABBREVIATION = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|st|jr|sr|inc|co|corp|ltd|vs|etc|approx|no|e\.g|i\.e|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|[a-z])$/i;
const SOFT = /^(?:,\s*(?:and\s+|then\s+|also\s+|but\s+)*|\s+(?:(?:and|then|also|but)\s+)+)/i;

export interface Clause extends Span {
  text: string;
}

/** [start, end) of quoted and bracketed text, which is never split. */
function shut(text: string): Span[] {
  return [...text.matchAll(/"[^"\n]*"|“[^”\n]*”|\([^)\n]*\)/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** Something was said before the comma: more than names and joining words. */
const saysSomething = (left: string) => /[a-z]{2,}/i.test(left.replace(new RegExp(`${PERSON}|${COMPANY}`, "g"), " ").replace(/\b(?:and|with|then|also|but|so|ok|okay)\b/gi, " "));

export function splitClauses(masked: string): Clause[] {
  const inside = shut(masked);
  const isShut = (i: number) => inside.some((s) => i > s.start && i < s.end);
  const cuts: { end: number; next: number }[] = [];
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    if (isShut(i)) continue;
    const ch = masked[i];
    if (ch === "\n" || ch === ";" || ch === "!" || ch === "?" || (ch === "." && /^(?:\s|$)/.test(masked.slice(i + 1)) && !ABBREVIATION.test(masked.slice(start, i)))) {
      cuts.push({ end: i, next: i + 1 });
      start = i + 1;
      continue;
    }
    if (ch !== "," && !/\s/.test(ch)) continue;
    const joint = SOFT.exec(masked.slice(i));
    if (!joint) continue;
    const next = i + joint[0].length;
    if (opens(masked.slice(next)) && saysSomething(masked.slice(start, i))) {
      cuts.push({ end: i, next });
      start = next;
    }
    i = next - 1;
  }
  cuts.push({ end: masked.length, next: masked.length });
  const out: Clause[] = [];
  let from = 0;
  for (const c of cuts) {
    let a = from;
    let b = c.end;
    while (a < b && /[\s,\-–—]/.test(masked[a])) a++;
    while (b > a && /[\s,]/.test(masked[b - 1])) b--;
    if (b > a) out.push({ text: masked.slice(a, b), start: a, end: b });
    from = c.next;
  }
  return out;
}
