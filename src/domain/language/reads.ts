import { COMPANY, PERSON } from "./clauses";
import { ACTION, NOUN_NEXT } from "./lexicon";
import type { OpenItem } from "./types";

/** The shapes a clause can take (spec 0006 section 1), over text whose names are masked. */

const PRON = String.raw`he|she|they`;
const ME = String.raw`(?:me|us)`;
const INTRODUCED = String.raw`(?:introduced|intro['’]?d|connected)`;
const re = (p: string) => new RegExp(p, "i");

export const INTRO = {
  /** "{A} introduced me to {B}" */
  aToB: re(String.raw`(?:(?<a>${PERSON})|\b(?<pron>${PRON}))(?:\s+(?:also|just|kindly|then))?\s+(?:${INTRODUCED}\s+${ME}\s+(?:to|with)|put\s+${ME}\s+in\s+touch\s+with)\s+(?<b>${PERSON})`),
  /** "Intro from {A} [to {B}]" */
  from: re(String.raw`\bintro(?:duction)?\s+(?:from|via|by|through)\s+(?<a>${PERSON})(?:\s+to\s+(?<b>${PERSON}))?`),
  /** "{A} introduced us", "{A} made the intro" */
  us: re(String.raw`(?<a>${PERSON})\s+(?:${INTRODUCED}\s+us\b(?!\s+(?:to|with))|made\s+(?:the|this|that)\s+(?:intro|introduction|connection)\b)`),
  /** "Met {B} via {A}" */
  via: re(String.raw`(?<b>${PERSON}).*?\b(?:via|through)\s+(?<a>${PERSON})`),
  /** "{A} sent me {Co}" */
  sentMe: re(String.raw`(?:(?<a>${PERSON})|\b(?<pron>${PRON}))\s+sent\s+${ME}\s+(?<c>${COMPANY})`),
  /** "{Co} … via {A}" */
  companyVia: re(String.raw`(?<c>${COMPANY}).*?\b(?:via|through|from)\s+(?<a>${PERSON})`),
  /** "I introduced {A} to {B}" */
  byMe: re(String.raw`(?:^|\b(?:i|we)\s+)(?:also\s+|just\s+)?${INTRODUCED}\s+(?<a>${PERSON})\s+(?:to|with|and)\s+(?:${PERSON}|${COMPANY})`),
};

/** "{P} will …", "she'll …", "Dana said she'll …" */
export const WAITING = re(
  String.raw`^(?:(?<who>${PERSON})(?:,?\s+(?:at|from|of)\s+${COMPANY})?|(?<co>${COMPANY})|(?<pron>${PRON})\b)\s*(?:will\b|['’]ll\b|(?:is|are)\s+going\s+to\b|promised\s+(?:me\s+)?(?:to\b|(?:(?:s?he|they)\s*(?:['’]d|['’]ll|would|will)\b))|said\s+(?:that\s+)?(?:s?he|they)\s*(?:['’]d|['’]ll|would|will)\b)\s*(?<what>.+)$`,
);
export const REMIND = re(String.raw`^(?:please\s+)?(?:remind\s+me\s+(?:to|about|that)|reminder\s*:?(?:\s+to\b)?)\s+(?<what>.+)$`);
export const FACT = re(String.raw`^(?:remember(?:\s+that)?|note\s+that|note\s*:|fyi\s*[,:]?)\s+(?<what>.+)$`);
export const CHECK_BACK = re(String.raw`^(?:(?:i['’]ll|we['’]ll|i\s+will|let['’]s|need\s+to|and|to|will)\s+)*(?:check(?:ing)?\s+back|circle\s+back|look\s+again)\b`);
export const FOLLOW_UP = re(String.raw`^(?:(?:i['’]ll|we['’]ll|i\s+will|need\s+to)\s+)?follow\s+up\s+with\b`);

const CUE = re(String.raw`^(?:(?:i|we)\s*(?:['’]ll|will)\s+|(?:i|we)\s+(?:need|have|promised)\s+to\s+|need\s+to\s+|to\s?do\s*:?\s+|(?:(?:i|we)\s+)?(?=owe\b|promised\b))`);
const ACTS = re(String.raw`^(?:${ACTION})\b(?!['’])${NOUN_NEXT}\s*\S`);
/** The promise's own words start here; null when the clause promises nothing. */
export function promiseStart(masked: string): number | null {
  const cue = CUE.exec(masked);
  if (cue) return cue[0].length;
  return ACTS.test(masked) ? 0 : null;
}

export const PRONOUN = /\b(?:he|him|his|she|her|hers|they|them|their)\b/i;
/** A pronoun someone reached: "called him", "coffee with her", "sent them the deck". */
export const REACHED = /\b(?:with|met|called|call|emailed|texted|messaged|pinged|saw|visited|sent|to|forwarded|phoned|rang)\s+(?:him|her|them)\b/i;
/** A company where a person is expected. */
export const COMPANY_REACHED = re(String.raw`\b(?:with|met|called|emailed|texted|messaged|pinged|visited|saw|to|sent|send|email|call|text)\s+(?:the\s+)?(?<c>${COMPANY})(?!['’]s?\s*\w*\s*${PERSON})`);

/* ───────────── Ticking off ───────────── */

const DONE = /\b(?:sent|emailed|shared|forwarded|did|done|finished|made|booked|scheduled|signed|paid|intro['’]?d|introduced)\b/i;
const IRREGULAR: Record<string, string> = { sent: "send", made: "make", did: "do", done: "do", paid: "pay", wrote: "write", "intro'd": "intro", introd: "intro", introduced: "intro", introduce: "intro", introduction: "intro" };
const SMALL = new Set(
  "a an the to of for and or with on in at by from about her him his them their she he they it my our your you me us i will ll that this these those up over again just also is are was be before after due today tomorrow monday tuesday wednesday thursday friday saturday sunday week next month d t s re"
    .split(" "),
);
function stem(w: string): string {
  const known = IRREGULAR[w];
  if (known) return known;
  const s = w.replace(/(?:ied|ies)$/, "y").replace(/(?<=[a-z]{3})(?:ing|ed)$/, "").replace(/(?<=[a-z]{2}[^s])s$/, "");
  return s.replace(/(.)\1$/, "$1").replace(/e$/, "");
}
export function contentWords(text: string, names: readonly string[] = []): Set<string> {
  const skip = new Set(names.flatMap((n) => n.toLowerCase().split(/\s+/)));
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => !SMALL.has(w) && !skip.has(w)).map((w) => stem(w.replace(/'s$/, ""))));
}

/** The one open item these words tick off: most of its words, at least two, and no other as good. */
export function tickedOff(raw: string, open: readonly OpenItem[], names: readonly string[]): OpenItem | null {
  if (!DONE.test(raw)) return null;
  const said = contentWords(raw, names);
  const hits = open.filter((o) => {
    const need = contentWords(o.text, names);
    const shared = [...need].filter((w) => said.has(w)).length;
    return shared >= 2 && shared / need.size >= 0.6;
  });
  return hits.length === 1 ? hits[0] : null;
}
