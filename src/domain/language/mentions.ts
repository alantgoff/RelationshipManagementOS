import { COMPANY, companyMark, PERSON, personMark, splitClauses, type Clause } from "./clauses";
import { findCompanies, slotsOf } from "./companies";
import { readDeal, type DealRead } from "./deals";
import { TITLE } from "./lexicon";
import { findPeople } from "./names";
import { PRONOUN } from "./reads";
import type { CompanyNews } from "./settle";
import type { CaptureInput, CompanyRef, PersonRef, PlanItem, Span } from "./types";

/** Swap each named span for its mark, keeping every position. */
function mask(text: string, spans: { span: Span; mark: string }[]): string {
  const out = text.split("");
  for (const { span, mark } of spans) out.fill(mark, span.start, span.end);
  return out.join("");
}

/** Who and what a text names, and the text with each name swapped for its mark: what the reader works on. */
export class Mentions {
  protected readonly today: string;
  protected readonly people: PersonRef[] = [];
  protected readonly personMarks: string[] = [];
  protected readonly companies: CompanyRef[];
  protected readonly companyMarks: string[] = [];
  protected readonly masked: string;
  protected readonly clauses: Clause[];
  protected readonly moves = new Map<number, DealRead>();
  protected readonly items: PlanItem[] = [];
  protected readonly news = new Map<string, CompanyNews>();
  /** The company each person is said to work at, by ref key. */
  protected readonly worksAt = new Map<string, string>();
  /** Who has been named so far, in order, for pronouns. */
  protected readonly named: PersonRef[] = [];
  protected readonly subject: PersonRef | null;

  constructor(
    protected readonly text: string,
    protected readonly input: CaptureInput,
  ) {
    this.today = input.today;
    const file = input.companies ?? [];
    let companies = findCompanies(text, file, input.people, input.companyChoices);
    const onlyCompanies = mask(text, companies.map((c) => ({ span: c.span, mark: this.companyMark(c) })));
    const moveSpans = splitClauses(onlyCompanies)
      .filter((c) => readDeal(c.text, this.raw(c), this.today))
      .map((c) => ({ start: c.start, end: c.end }));
    const mentions = findPeople(text, {
      people: input.people,
      subjectId: input.subjectId,
      taken: [...companies.map((c) => c.span), ...moveSpans],
      employerAfter: (end) => {
        const c = companies.find((x) => x.span.start > end && new RegExp(String.raw`^,?\s*(?:${TITLE}\s+)?(?:at|from|of|@)\s+$`, "i").test(text.slice(end, x.span.start)));
        return c?.label ?? null;
      },
    });
    const owner = input.people.find((p) => p.id === input.subjectId);
    this.subject = owner ? { key: "p0", mention: "", span: null, status: "known", personId: owner.id, label: owner.fullName, candidates: [] } : null;
    if (this.subject) this.people.push(this.subject);
    const spans: { span: Span; mark: string }[] = [];
    for (const m of mentions) {
      const isSubject = this.subject && m.personId === this.subject.personId;
      const ref = isSubject ? this.subject! : (this.people.find((p) => p.key === m.key) ?? m);
      if (!this.people.includes(ref)) this.people.push(ref);
      spans.push({ span: m.span!, mark: this.personMark(ref) });
    }
    // "Met Dana at Nobu": beside someone already known, a new name after "at" is as likely a restaurant.
    companies = companies.filter((c) => {
      if (c.status !== "new" || slotsOf.get(c) !== "at") return true;
      const beside = mentions.find((m) => m.span!.end <= c.span.start && /^,?\s*(?:at|@)\s+$/i.test(text.slice(m.span!.end, c.span.start)));
      return !beside || beside.status !== "known" || /intro|connected\s+(?:me|us)/i.test(text.slice(0, c.span.start)) || companies.some((o) => o !== c && o.key === c.key);
    });
    this.companies = companies;
    this.masked = mask(text, [...companies.map((c) => ({ span: c.span, mark: this.companyMark(c) })), ...spans]);
    this.clauses = splitClauses(this.masked);
    this.clauses.forEach((c, i) => {
      const move = readDeal(c.text, this.raw(c), this.today);
      if (move) this.moves.set(i, move);
    });
  }

  /* ───────────── Names and marks ───────────── */

  protected raw = (c: Span) => this.text.slice(c.start, c.end);
  protected markFor(list: string[], key: string, make: (n: number) => string): string {
    if (!list.includes(key)) list.push(key);
    return make(list.indexOf(key));
  }
  protected companyMark = (c: CompanyRef) => this.markFor(this.companyMarks, c.key, companyMark);
  protected personMark = (p: PersonRef) => this.markFor(this.personMarks, p.key, personMark);
  protected personOf = (mark: string) => this.people.find((p) => p.key === this.personMarks[mark.charCodeAt(0) - 0xe000])!;
  protected companyOf = (mark: string) => this.companies.find((c) => c.key === this.companyMarks[mark.charCodeAt(0) - 0xe800])!;
  protected fileOf = (c: CompanyRef) => this.input.companies?.find((k) => k.id === c.companyId);
  protected known = (p: PersonRef) => this.input.people.find((k) => k.id === p.personId);
  protected peopleIn = (masked: string): { ref: PersonRef; at: number }[] => {
    const seen = new Set<string>();
    return [...masked.matchAll(new RegExp(PERSON, "g"))]
      .map((m) => ({ ref: this.personOf(m[0]), at: m.index }))
      .filter(({ ref }) => !seen.has(ref.key) && seen.add(ref.key));
  };
  protected companiesIn = (masked: string) => [...masked.matchAll(new RegExp(COMPANY, "g"))].map((m) => this.companyOf(m[0]));

  /** Whose a "she" or "them" is: the person the page is about, else the one person named before it. */
  protected pronoun(at: number): PersonRef | null {
    if (this.subject) return this.subject;
    const before = this.named.filter((p) => !p.span || p.span.start < at || this.items.some((i) => "who" in i && i.who === p.key));
    if (before.length <= 1) return before[0] ?? null;
    const key = `q:${before.map((p) => p.key).join("+")}`;
    const had = this.people.find((p) => p.key === key);
    if (had) return had;
    const word = PRONOUN.exec(this.masked.slice(at))?.[0] ?? "they";
    // Someone new has no id yet, so everyone here is offered by their key in this plan.
    const ref: PersonRef = { key, mention: word, span: null, status: "ambiguous", candidates: before.map((p) => ({ id: p.key, label: p.label ?? p.newPerson?.fullName ?? p.mention })) };
    this.people.push(ref);
    return ref;
  }

  /** "Call with Halcyon" means the one person there; several is a question, none is no one. */
  protected personAt(c: CompanyRef): PersonRef | null {
    const linked = [...this.worksAt].filter(([, company]) => company === c.key).map(([p]) => this.people.find((x) => x.key === p)!);
    if (linked.length === 1) return linked[0];
    const there = this.input.people.filter((p) => c.companyId && p.companyId === c.companyId);
    if (!there.length) return null;
    const already = there.length === 1 ? this.people.find((p) => p.personId === there[0].id) : this.people.find((p) => p.key === `at:${c.key}`);
    if (already) return already;
    const recent = [...there].sort((a, b) => (b.lastInteractionAt?.getTime() ?? 0) - (a.lastInteractionAt?.getTime() ?? 0));
    const ref: PersonRef =
      there.length === 1
        ? { key: `at:${c.key}`, mention: c.mention, span: null, status: "known", personId: there[0].id, label: there[0].fullName, candidates: [] }
        : { key: `at:${c.key}`, mention: `someone at ${c.label}`, span: null, status: "ambiguous", candidates: recent.map((p) => ({ id: p.id, label: p.fullName })) };
    this.people.push(ref);
    return ref;
  }

  protected companyNews(c: CompanyRef): CompanyNews {
    let n = this.news.get(c.key);
    if (!n) {
      n = { ref: c, facts: {}, employs: false, founder: false, investor: false, spoke: false };
      this.news.set(c.key, n);
    }
    return n;
  }
  protected companyOfPerson(p: PersonRef): CompanyRef | null {
    const said = this.known(p)?.companyId ? undefined : this.worksAt.get(p.key);
    if (said) return this.companies.find((c) => c.key === said) ?? null;
    const file = this.input.companies?.find((c) => c.id === this.known(p)?.companyId);
    if (!file) return null;
    const had = this.companies.find((c) => c.companyId === file.id);
    if (had) return had;
    const ref: CompanyRef = { key: `of:${p.key}`, mention: "", span: { start: 0, end: 0 }, status: "known", companyId: file.id, label: file.name };
    this.companies.push(ref);
    return ref;
  }
}
