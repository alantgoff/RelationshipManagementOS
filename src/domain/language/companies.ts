import { NOT_NAMES, SECTORS, TITLE, WORD_COMPANIES, roundIn } from "./lexicon";
import type { CompanyFacts, CompanyRef, KnownCompany, KnownPerson, Span } from "./types";
import { adjacent, allLowerCase, oneEditAway, overlaps, wordsOf, type Word } from "./words";

/** Which companies a sentence names, and what it says they are (spec 0006 section 6). Pure. */

const spelling = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Words that lead straight into a company: the object of a stage phrase, or "tracking". */
const BEFORE_COMPANY = new RegExp(
  String.raw`(?:\b(?:pass(?:ed|ing)?|pass)\s+on|\btoo\s+early\s+for|\b(?:tracking|parking|parked)|\binvested\s+in|\b(?:move|moved|moving|taking|took|bringing|brought|put|mark|marked)|\bdiligence\s+(?:on|with)|\bterm\s+sheet(?:\s+is)?(?:\s+(?:out|sent))?\s+to|\b(?:sent|gave|issued)(?=\s+\S+(?:\s+\S+){0,2}\s+(?:a|the|our)\s+term\s+sheet)|\blost(?=\s+\S+(?:\s+\S+){0,2}\s+to\b)|\bsent\s+(?:me|us))\s+$`,
  "i",
);
/** And words that can only follow one. */
const AFTER_COMPANY = /^\s+(?:(?:is|are)\s+raising|raising|went\s+with|signed\s+our\s+term|is\s+too\s+early)\b/i;
const AFTER_AS_EMPLOYER = new RegExp(String.raw`^(?:['’]s)?\s+${TITLE}\b,?\s+(?:is\s+)?\p{Lu}`, "iu");
const TITLE_BEFORE = new RegExp(String.raw`\b${TITLE}\s+(?:of|at|from|for|@)\s+$`, "i");
/** "Dana Ruiz at Northbeam", "Maya from Benchmark", "Ravi, at Tidewell": beside a person. */
const AT_OR_FROM = /(?:^|\s|,)(at|from|@)\s+$/i;
/** "email from Dana": what comes after is a person. */
const FROM_A_PERSON = /\b(?:intro|email|call|text|note|message|dm|word|referral|heard|back|pitch|deck|memo|update)\s+from\s+$/i;

/** "They're", "She'd": a capital at the start of a sentence, not a name. */
const CONTRACTION = /^(?:i|we|you|he|she|it|they|that|there|who|what|let|here)['’]/;

/** Runs of up to three capitalised words that could be a name. */
export function capitalRuns(text: string, words: Word[]): Word[][] {
  const runs: Word[][] = [];
  let run: Word[] = [];
  for (const w of words) {
    const fits = w.capital && !NOT_NAMES.has(w.key) && !CONTRACTION.test(w.key);
    // "Hillel's Dana": a possessive ends the name before it.
    if (fits && run.length && run.length < 3 && adjacent(text, run[run.length - 1], w)) run.push(w);
    else {
      if (run.length) runs.push(run);
      run = fits ? [w] : [];
    }
  }
  if (run.length) runs.push(run);
  return runs;
}

function besidePerson(text: string, at: Span, people: readonly KnownPerson[], runs: Word[][]): "at" | "from" | null {
  const before = text.slice(0, at.start);
  const m = AT_OR_FROM.exec(before);
  if (!m || FROM_A_PERSON.test(before)) return null;
  const end = m.index;
  const left = wordsOf(text.slice(0, end + 1)).pop();
  if (!left || !/^[\s,]*$/.test(text.slice(left.end, end))) return null;
  const isName = runs.some((r) => r[r.length - 1].start === left.start) || people.some((p) => `${p.fullName} ${p.preferredName ?? ""}`.toLowerCase().split(/\s+/).includes(left.key));
  return isName ? (m[1].toLowerCase() === "from" ? "from" : "at") : null;
}

/** Whether a new company named here is one: its slot, or null. "at" beside a known person may only be a place. */
export type CompanySlot = "stage" | "title" | "at" | "from";
export const slotsOf = new WeakMap<CompanyRef, CompanySlot | null>();

function slotOf(text: string, span: Span, people: readonly KnownPerson[], runs: Word[][]): CompanySlot | null {
  const before = text.slice(0, span.start);
  const after = text.slice(span.end);
  if (BEFORE_COMPANY.test(before) || AFTER_COMPANY.test(after)) return "stage";
  if (TITLE_BEFORE.test(before) || AFTER_AS_EMPLOYER.test(after)) return "title";
  return besidePerson(text, span, people, runs);
}

export function findCompanies(text: string, known: readonly KnownCompany[], people: readonly KnownPerson[] = [], choices: Record<string, string> = {}): CompanyRef[] {
  const words = wordsOf(text);
  const runs = capitalRuns(text, words);
  const lower = allLowerCase(text);
  const found: (Omit<CompanyRef, "key"> & { slot: CompanySlot | null })[] = [];
  const take = (span: Span, rest: Pick<CompanyRef, "status" | "label" | "companyId" | "candidate">, slot: CompanySlot | null) => {
    if (!found.some((f) => overlaps(f.span, span))) found.push({ mention: text.slice(span.start, span.end), span, slot, ...rest });
  };
  // Someone's full name holds its words: "Paul Mercer" is not the company Mercer.
  const names = people.flatMap((p) => {
    const re = new RegExp(String.raw`(?<![\p{L}\p{N}])${p.fullName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\p{L}\p{N}])`, "giu");
    return p.fullName.trim().includes(" ") ? [...text.matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length })) : [];
  });

  const byName = new Map(known.map((c) => [spelling(c.name), c]));
  // The owner's own companies, longest reading first, so "Halcyon Labs" is not read as Halcyon.
  for (let n = 5; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const part = words.slice(i, i + n);
      if (!part.every((w, k) => k === 0 || /^[ .&-]{1,3}$/.test(text.slice(part[k - 1].end, w.start)))) continue;
      const span = { start: part[0].start, end: part[n - 1].end };
      const hit = byName.get(spelling(text.slice(span.start, span.end)));
      if (!hit || names.some((s) => overlaps(s, span))) continue;
      const slot = slotOf(text, span, people, runs);
      const everyday = n === 1 && (WORD_COMPANIES.has(part[0].key) || NOT_NAMES.has(part[0].key));
      const opensSentence = /(?:^|[.!?;\n]\s*)$/.test(text.slice(0, span.start));
      if (everyday && !slot && (!part[0].capital || opensSentence)) continue;
      take(span, { status: "known", companyId: hit.id, label: hit.name }, slot);
    }
  }
  if (!lower) {
    for (const run of runs) {
      const span = { start: run[0].start, end: run[run.length - 1].end };
      if (names.some((s) => overlaps(s, span))) continue;
      const slot = slotOf(text, span, people, runs);
      const label = text.slice(span.start, span.end);
      const chosen = choices[label.toLowerCase()];
      const picked = known.find((c) => c.id === chosen);
      const near = chosen === "new" ? undefined : known.find((c) => spelling(label).length >= 5 && oneEditAway(spelling(c.name), spelling(label)));
      if (picked) take(span, { status: "known", companyId: picked.id, label: picked.name }, slot);
      else if (near && (slot || /\b(?:with|called|emailed|texted|met)\s+$/i.test(text.slice(0, span.start)))) take(span, { status: "maybe", label, candidate: { id: near.id, label: near.name } }, slot);
      else if (slot) take(span, { status: "new", label }, slot);
    }
  }
  // One company, one key, however often it is named.
  const refs: CompanyRef[] = [];
  const key = new Map<string, string>();
  for (const { slot, ...f } of found.sort((a, b) => a.span.start - b.span.start)) {
    const id = f.companyId ?? spelling(f.label);
    if (!key.has(id)) key.set(id, `c${key.size + 1}`);
    const ref = { ...f, key: key.get(id)! };
    slotsOf.set(ref, slot);
    refs.push(ref);
  }
  return refs;
}

/* ───────────── What the words say a company is ───────────── */

const RAISE_CONTEXT = /\b(?:raising|raise|raised|round|is\s+doing|closing)\b/i;
const DENIED = /\b(?:not|never|isn['’]t|aren['’]t|won['’]t|might|may|maybe|probably|if|before|after|last|previous|thinking|considering|hoping|wants?|planning|plans?)\b[^,;]*$/i;
const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const AMOUNT = String.raw`(?<dollar>\$)?\s?(?<n>\d+(?:,\d{3})*(?:\.\d+)?)\s?(?<unit>k|thousand|mm|mil|million|m|bn|billion|b)?(?![\w%])`;

function raisingIn(text: string): number | undefined {
  const m =
    new RegExp(String.raw`\brais(?:ing|e)\s+(?:(?:a|an|about|around|another|up\s+to)\s+)*~?${AMOUNT}`, "i").exec(text) ??
    new RegExp(String.raw`(?=\$)${AMOUNT}(?=\s+(?:pre-?\s?seed|seed|series\s+[a-h]|round|raise)\b)`, "i").exec(text);
  if (!m || DENIED.test(text.slice(0, m.index))) return undefined;
  const n = Number(m.groups!.n.replace(/,/g, "")) * (m.groups!.unit ? UNIT[m.groups!.unit.toLowerCase()] : 1);
  // "raising 3" is not an amount anyone meant in dollars.
  return n >= 10_000 && Number.isSafeInteger(Math.round(n)) ? Math.round(n) : undefined;
}

function sectorIn(text: string, owners: readonly string[]): string | undefined {
  const all = [...owners.map((s) => ({ s, own: s })), ...SECTORS.map((s) => ({ s, own: undefined as string | undefined }))].sort((a, b) => b.s.length - a.s.length);
  let best: { at: number; value: string } | undefined;
  for (const { s, own } of all) {
    const m = new RegExp(String.raw`(?<![\w-])${s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\w-])`, "i").exec(text);
    if (m && (!best || m.index < best.at)) best = { at: m.index, value: own ?? m[0] };
  }
  return best?.value;
}

/**
 * The facts in a clause whose names are masked. On a company already on file a
 * round counts only beside the raise itself ("their seed memo" is not news),
 * and a sector only as a description ("a fintech startup", "seed fintech").
 */
export function factsIn(masked: string, isNew: boolean, owners: readonly string[]): CompanyFacts {
  const facts: CompanyFacts = {};
  const raising = raisingIn(masked);
  const round = roundIn(masked);
  const roundAt = round ? masked.search(/\b(?:pre-?\s?seed|seed|series[\s-][a-h]|growth)\b/i) : -1;
  if (round && (isNew || raising !== undefined || RAISE_CONTEXT.test(masked)) && !DENIED.test(masked.slice(0, roundAt))) facts.round = round;
  if (raising !== undefined) facts.raisingUsd = raising;
  const sector = sectorIn(masked, owners);
  if (sector) {
    const s = sector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const describes = new RegExp(String.raw`(?:seed|series\s+[a-h]|growth|is\s+an?|an?)\s+${s}\b|${s}\s+(?:startup|company|platform|round)\b`, "i").test(masked);
    // "about security" is what was talked about.
    const topic = new RegExp(String.raw`\b(?:about|on|re|regarding|discuss(?:ed)?)\s+(?:\w+\s+){0,2}${s}\b`, "i").test(masked);
    if (!topic && (isNew || describes)) facts.sector = sector;
  }
  return facts;
}
