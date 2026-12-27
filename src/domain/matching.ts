import { ROLE_LABELS, type AskKind, type CompanyKind, type Health, type Role } from "./enums";

/**
 * Who in the owner's network might help with an ask (spec 0008 section 2).
 * Pure, and it reads only what the owner has written: roles, titles, tags,
 * companies, notes. It is a starting list, never a verdict: the owner adds
 * anyone they like, and nobody is suggested on a weak guess.
 */

export interface AskToMatch {
  kind: AskKind;
  title: string;
  detail: string | null;
}

/** The company that is asking. */
export interface AskingCompany {
  id: string;
  sector: string | null;
}

/** One of the owner's people, as far as matching reads them. */
export interface PersonToMatch {
  id: string;
  roles: Role[];
  title: string | null;
  tags: string[];
  companyId: string | null;
  company: string | null;
  companyKind: CompanyKind | null;
  companySector: string | null;
  notes: string | null;
  howWeMet: string | null;
  health: Health;
  lastContactAt: Date | null;
  archived: boolean;
}

export interface Suggestion {
  personId: string;
  score: number;
  /** What matched, in one line: "Operator · VP Sales at Northwind · tagged sales". */
  reason: string;
}

/** The roles that usually help with each kind of ask, best first. */
export const HELPING_ROLES: Record<AskKind, readonly Role[]> = {
  hire: ["operator"],
  customer: ["corporate"],
  investor: ["co_investor"],
  advice: ["mentor", "operator", "founder"],
  other: [],
};

export const MAX_SUGGESTIONS = 5;
/** Below this, a person is a guess, and a guess is not suggested. */
export const MIN_SCORE = 3;
const WORDS_CAP = 9;

/**
 * Words that say nothing about who could help: grammar, how an ask is phrased,
 * and seniority. "Head of Sales" is about sales; every other head of something
 * is not a match for it.
 */
const COMMON = [
  "a about after all also an and any anyone are as at be been before but by can could do does done for from get give had has have he help helping her him his how i if in into is it its just let like may me more most much must my no not now of on one only or our out over own per she should so some somebody someone than that the their them then there these they this those through to too up us very was we well were what when where which while who whose why will with would you your",
  "ask based best candidate company business expert experience experienced find first good great hire hiring ideal intro introduction know known lead led looking made make meet met month need new next people person raise raised raising ran recommend right role round run running seek series start started startup strong team two want week work worked working year",
  "chief director exec executive head junior leader manager officer partner president principal senior staff vice vp evp svp",
].flatMap((line) => line.split(" "));

/** What an ask of this kind says anyway: every corporate has customers, and every fund is an investor. */
const KIND_WORDS: Record<AskKind, readonly string[]> = {
  hire: ["job", "opening", "position"],
  customer: ["buyer", "client", "customer", "partnership", "pilot"],
  investor: ["capital", "check", "cheque", "fund", "funding", "invest", "investment", "investor", "money", "vc", "venture"],
  advice: ["advice", "advise", "advisor", "adviser", "mentor"],
  other: [],
};

/**
 * One form for a word and its plural: "companies" and "company", "boxes" and
 * "box", "warehouses" and "warehouse". A plural in "-ses" may come from either
 * "-s" or "-se", so the "e" goes from both. The form is only compared, never shown.
 */
function stem(word: string): string {
  let w = word;
  if (w.length > 3 && w.endsWith("sis")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("ie")) return `${w.slice(0, -2)}y`;
  if (w.length > 3 && /(s|x|z|ch|sh|o)e$/.test(w)) return w.slice(0, -1);
  return w;
}
const COMMON_STEMS = new Set(COMMON.map(stem));

/** "Series A", "Series A/B", "Series B or C": the letter is the round, so it stays with the word. */
const SERIES = /\bseries[\s-]+([a-h])\b((?:\s*[/&,–-]\s*[a-h]\b|\s+(?:and|or|to)\s+[b-h]\b)*)/g;

/**
 * The words of a text that could match, as compared, each with how it reads.
 * Lower-cased, common words out, a word and its plural as one. A round is one
 * word: "Series A" is not "Series B", and pre-seed is not seed.
 */
function wordsOf(text: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const rest = (text ?? "")
    .toLowerCase()
    .replace(/n['’]t\b|['’](?:s|re|ve|ll|d|m)\b/g, "")
    .replace(SERIES, (_, first: string, more: string) => {
      for (const letter of [first, ...(more.match(/\b[a-h]\b/g) ?? [])]) out.set(`series ${letter}`, `Series ${letter.toUpperCase()}`);
      return " ";
    })
    .replace(/\bpre[\s-]?seed\b/g, () => {
      out.set("pre-seed", "pre-seed");
      return " ";
    })
    // A design partner is a first customer, not a designer.
    .replace(/\bdesign partners?\b/g, " ");
  for (const word of rest.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const w = stem(word);
    if (word.length > 1 && !COMMON_STEMS.has(w) && !out.has(w)) out.set(w, word);
  }
  return out;
}

/** The words of a text that could match, in the one form a word and its plural share. */
export const matchWords = (text: string | null | undefined): string[] => [...wordsOf(text).keys()];

/** The words of an ask that say who could help, each as the owner wrote it. */
function wordsOfAsk(ask: AskToMatch): Map<string, string> {
  const words = wordsOf(`${ask.title}\n${ask.detail ?? ""}`);
  for (const w of KIND_WORDS[ask.kind]) words.delete(stem(w));
  return words;
}

const sameText = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

interface Scored extends Suggestion {
  lastContactAt: Date | null;
}

function score(ask: AskToMatch, askWords: ReadonlyMap<string, string>, company: AskingCompany, p: PersonToMatch): Scored | null {
  const reason: string[] = [];
  let total = 0;

  const role = HELPING_ROLES[ask.kind].find((r) => p.roles.includes(r));
  if (role) {
    total += 3;
    reason.push(ROLE_LABELS[role]);
  }
  const fund = ask.kind === "investor" && p.companyKind === "investor";
  if (fund) total += 2;

  // Each word of the ask counts once, where it matches best.
  const title = new Set(matchWords(p.title));
  const tags = new Map(p.tags.flatMap((t) => matchWords(t).map((w) => [w, t] as const)));
  const firm = new Set([...matchWords(p.company), ...matchWords(p.companySector)]);
  const written = new Set([...matchWords(p.notes), ...matchWords(p.howWeMet)]);
  let words = 0;
  let titleHit = false;
  let firmHit = false;
  const tagged = new Set<string>();
  const mentioned: string[] = [];
  for (const [w, asWritten] of askWords) {
    if (title.has(w) || tags.has(w)) {
      words += 3;
      if (title.has(w)) titleHit = true;
      else tagged.add(tags.get(w)!);
    } else if (firm.has(w)) {
      words += 2;
      firmHit = true;
    } else if (written.has(w)) {
      words += 1;
      mentioned.push(asWritten);
    }
  }
  total += Math.min(words, WORDS_CAP);

  const sector = sameText(p.companySector, company.sector);
  if (sector) total += 2;

  // With no schedule set, someone never spoken to is still a stranger.
  if (p.health === "fresh" || p.health === "warm") total += 1;
  else if (p.health === "cold" || p.health === "never" || p.lastContactAt == null) total -= 1;

  // Working in the same sector, and being in touch, say nothing about this ask on their own.
  if (total < MIN_SCORE || (!role && !fund && words === 0)) return null;

  // Where they work is worth saying whenever it is part of why: their title, their firm, their sector, or an investor's fund.
  const at = p.title && p.company ? `${p.title} at ${p.company}` : (p.title ?? p.company);
  if (at && (titleHit || firmHit || sector || fund || role != null)) reason.push(at);
  if (tagged.size) reason.push(`tagged ${[...tagged].join(", ")}`);
  if (sector) reason.push(`also in ${p.companySector!.trim()}`);
  if (mentioned.length) reason.push(`your notes mention ${mentioned.slice(0, 2).join(" and ")}`);
  return { personId: p.id, score: total, reason: reason.join(" · "), lastContactAt: p.lastContactAt };
}

/**
 * Up to five people who might help with `ask`, best first. Never someone at
 * the asking company, an archived person, or anyone in `taken` (already a
 * candidate). Ties go to whoever the owner spoke to most recently.
 */
export function suggestCandidates(ask: AskToMatch, company: AskingCompany, people: readonly PersonToMatch[], taken: ReadonlySet<string> = new Set()): Suggestion[] {
  const askWords = wordsOfAsk(ask);
  return people
    .filter((p) => !p.archived && p.companyId !== company.id && !taken.has(p.id))
    .flatMap((p) => score(ask, askWords, company, p) ?? [])
    .sort((a, b) => b.score - a.score || (b.lastContactAt?.getTime() ?? 0) - (a.lastContactAt?.getTime() ?? 0))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ personId, score, reason }) => ({ personId, score, reason }));
}
