import type { DealStage } from "@/domain/enums";
import { COMPANY } from "./clauses";
import { checkBackDay, whenHappened, without } from "./when";
import { upperFirst } from "./words";

/**
 * Which words move a deal, and to where (spec 0006 section 6). Pure, over a
 * clause whose names are masked. A move is read only when the owner says it is
 * done or being done: the words before the phrase must all be ones that say so.
 */

export interface DealRead {
  /** The company's mark as it stands in the clause; null means the company the sentence is already about. */
  mark: string | null;
  /** "Passed on Halcyon and Quillbase": the others the same words move. */
  also?: string[];
  stage: DealStage;
  reason?: string;
  /** tracking: the day named in the same clause. */
  revisitOn?: string;
  /** Words beside the move that nothing was read from. */
  rest?: string;
}

const C = String.raw`(?<c>${COMPANY}|it\b|them\b|this\s+one\b)`;
/** All that may come before the phrase: who decided (us), and when. Anything else is a hedge or someone else. */
const LEAD = String.raw`^(?:(?:so|ok|okay|and|then|also|just|finally|officially|we|i|we['’]re|we\s+are|i['’]m|i\s+am|we['’]ve|we\s+have|i['’]ve|i\s+have|decided|today|yesterday|this\s+(?:morning|afternoon)|now|it['’]s|they['’]re|still)[\s,:]+)*`;
const DILIGENCE = String.raw`(?:diligence|due\s+diligence|dd)`;
const PARTNERS = String.raw`(?:the\s+|a\s+|our\s+)?(?:partner\s+meeting|partners(?:\s+meeting)?|partnership|ic|investment\s+committee)`;
const MOVE = String.raw`(?:move|moved|moving|put|mark|marked|take|took|taking|bring|brought|bringing)`;
const TO = String.raw`(?:back\s+)?(?:to|into|in|as)`;

/** With no company named, only a reason or nothing at all may follow. */
const BARE_END = String.raw`(?=\s*(?:$|[,:–—-]|because\b|since\b))`;

const rules: [string, DealStage][] = [
  [String.raw`(?:passed|passing|pass|decided\s+to\s+pass|to\s+pass)\s+on\s+${C}(?!\s+(?:to|along)\b)`, "passed"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+passed\b`, "passed"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+${DILIGENCE}\b`, "diligence"],
  [String.raw`(?:started|starting|in)\s+${DILIGENCE}\s+(?:on|with)\s+${C}`, "diligence"],
  [String.raw`${C}\s+(?:is\s+)?(?:now\s+)?in(?:to)?\s+${DILIGENCE}\b`, "diligence"],
  [String.raw`${MOVE}\s+${C}\s+to\s+${PARTNERS}\b`, "partner_meeting"],
  [String.raw`(?:sent|gave|issued)\s+${C}\s+(?:a|the|our)\s+term\s+sheet\b`, "term_sheet"],
  [String.raw`(?:the\s+|our\s+)?term\s+sheet\s+(?:is\s+)?(?:out|sent)\s+to\s+${C}`, "term_sheet"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+term\s+sheet\b`, "term_sheet"],
  [String.raw`invested\s+in\s+${C}`, "won"],
  [String.raw`${C}\s+signed\s+our\s+term\s+sheet\b`, "won"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+(?:invested|won)\b`, "won"],
  [String.raw`lost\s+${C}\s+to\s+(?<x>.+)`, "lost"],
  [String.raw`${C}\s+went\s+with\s+(?<x>.+)`, "lost"],
  [String.raw`(?:too\s+early|early)\s+for\s+${C}`, "tracking"],
  [String.raw`${C}\s+is\s+(?:still\s+)?too\s+early\b(?:\s+for\s+us)?`, "tracking"],
  [String.raw`(?:tracking|parking|parked)\s+${C}`, "tracking"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+tracking\b`, "tracking"],
  [String.raw`${MOVE}\s+${C}\s+${TO}\s+met\b`, "met"],
  // Said of the company the sentence is already about.
  [String.raw`(?:passed|passing)${BARE_END}`, "passed"],
  [String.raw`too\s+early(?:\s+for\s+(?:us|now))?${BARE_END}`, "tracking"],
];
const RULES = rules.map(([p, stage]) => ({ re: new RegExp(LEAD + p, "i"), stage }));
/** "Pass" as an order says it is to be done; as "to pass" it needs "decided" before it. */
const UNDECIDED = /^(?:(?!decided).)*\bto\s+pass\b|\bstill\s+pass\b/i;

const REASON = /^\s*(?:,\s*)?(?:because(?:\s+of)?\b|since\b|:|[–—-]|,)\s*(\S.*)$/i;
const UNSURE_AFTER = /^[\s,]*(?:maybe|probably|perhaps|possibly|if|unless|i\s+think|i\s+guess|once|when|until|or)\b/i;
/** Any mention of such a move, whoever made it and however unsure: never a conversation. */
const SHAPE = new RegExp(
  String.raw`\b(?:pass(?:ed|es|ing)?\s+on|invest(?:ed|ing)?\s+in|too\s+early\s+for|(?:move|moved|moving)|(?:tracking|parking|park|track)|lost|lose)\s+${COMPANY}|${COMPANY}\s+(?:went\s+with|signed\s+(?:our|their|a)\s+term|passed\b)`,
  "i",
);
export const looksLikeAMove = (masked: string) => SHAPE.test(masked);

const MORE = new RegExp(String.raw`^(?:\s*(?:,\s*and|,|and|&)\s*${COMPANY})+`, "i");
const COMPANY_MARK = new RegExp(`^${COMPANY}$`);

/** `raw` is the clause as written, at the same positions as `masked`. */
export function readDeal(masked: string, raw: string, today: string): DealRead | null {
  for (const { re, stage } of RULES) {
    const m = re.exec(masked);
    if (!m || UNDECIDED.test(m[0])) continue;
    const c = m.groups?.c;
    const mark = c && COMPANY_MARK.test(c) ? c : null;
    if (stage === "lost") {
      const phrase = raw.slice(m.index).trim();
      if (UNSURE_AFTER.test(m.groups!.x)) return null;
      const when = whenHappened(phrase, today);
      return when?.future ? null : { mark, stage, reason: sentence(without(phrase, when?.phrase)) };
    }
    const end = m.index + m[0].length;
    const more = MORE.exec(masked.slice(end))?.[0] ?? "";
    const read = { mark, stage, ...(more ? { also: more.match(new RegExp(COMPANY, "g"))! } : {}) };
    const rest = raw.slice(end + more.length);
    if (UNSURE_AFTER.test(rest)) return null;
    const why = REASON.exec(rest)?.[1];
    const day = stage === "tracking" ? checkBackDay(rest, today) : null;
    if (day) return { ...read, revisitOn: day.date, ...leftBeside(without(rest, day.phrase)) };
    if (why && stage === "passed") return { ...read, reason: tidy(why) };
    if (why && stage === "tracking") return { ...read, ...leftBeside(why) };
    const when = whenHappened(rest, today);
    return when?.future ? null : { ...read, ...leftBeside(without(rest, when?.phrase)) };
  }
  return null;
}

export const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/\s+([,.;:])/g, "$1").replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "").trim();
export const sentence = (s: string) => upperFirst(tidy(s));
/** Joining words left over from a phrase say nothing by themselves. */
function leftBeside(s: string): { rest?: string } {
  const rest = tidy(s.replace(/^\s*(?:check|circle|look)\s+(?:back|again)\b/i, ""));
  return /[\p{L}\p{N}]{2,}/u.test(rest.replace(/\b(?:now|again|for|now|though|and|on|in|the|stage|meeting|as|well|next|this|week)\b/gi, "")) ? { rest } : {};
}
