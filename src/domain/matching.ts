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

/** Words that say nothing about who could help. */
const COMMON = new Set(
  "a an and are as at be been by can could for from has have help helping i in into intro introduction is it its looking me my need needs of on one or our person someone that the their them they this to us want wants we who will with would you your".split(" "),
);

/** "partners" and "partner" are one word; so are "companies" and "company". */
function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** The words of a text that could match: lower-cased, common words out, plural endings dropped. */
export function matchWords(text: string | null | undefined): string[] {
  const words = (text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length > 1 && !COMMON.has(w)).map(singular))];
}

const sameText = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

interface Scored extends Suggestion {
  lastContactAt: Date | null;
}

function score(ask: AskToMatch, askWords: string[], company: AskingCompany, p: PersonToMatch): Scored | null {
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
  for (const w of askWords) {
    if (title.has(w) || tags.has(w)) {
      words += 3;
      if (title.has(w)) titleHit = true;
      else tagged.add(tags.get(w)!);
    } else if (firm.has(w)) {
      words += 2;
      firmHit = true;
    } else if (written.has(w)) {
      words += 1;
      mentioned.push(w);
    }
  }
  total += Math.min(words, WORDS_CAP);

  const sector = sameText(p.companySector, company.sector);
  if (sector) total += 2;

  if (p.health === "fresh" || p.health === "warm") total += 1;
  else if (p.health === "cold" || p.health === "never") total -= 1;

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
  const askWords = matchWords(`${ask.title} ${ask.detail ?? ""}`);
  return people
    .filter((p) => !p.archived && p.companyId !== company.id && !taken.has(p.id))
    .flatMap((p) => score(ask, askWords, company, p) ?? [])
    .sort((a, b) => b.score - a.score || (b.lastContactAt?.getTime() ?? 0) - (a.lastContactAt?.getTime() ?? 0))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ personId, score, reason }) => ({ personId, score, reason }));
}
