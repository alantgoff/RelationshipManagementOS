import { suggestDueDate } from "@/domain/due-dates";
import type { Role } from "@/domain/enums";
import { addDays } from "@/lib/time";
import { COMPANY, PERSON, type Clause } from "./clauses";
import { factsIn } from "./companies";
import { looksLikeAMove, tidy, type DealRead } from "./deals";
import { contactType, TITLE } from "./lexicon";
import { isTopic } from "./names";
import { Mentions } from "./mentions";
import { CHECK_BACK, COMPANY_REACHED, FACT, FOLLOW_UP, INTRO, PRONOUN, promiseStart, REACHED, REMIND, tickedOff, WAITING } from "./reads";
import { settleCompany } from "./settle";
import type { CaptureInput, CapturePlan, CompanyRef, Leftover, PersonRef, PlanItem, PlanWarning, Span } from "./types";
import { checkBackDay, whenHappened, without } from "./when";
import { upperFirst } from "./words";

/** Reads what the owner wrote into a plan to confirm (spec 0006). Pure: nothing is saved here, and nothing is invented. */

export const MAX_CAPTURE_CHARS = 2_000;
const SUMMARY_MAX = 300;
const DEFAULT_DAYS = 7;

type Interaction = Extract<PlanItem, { kind: "interaction" }>;
const EMPTY = { people: [], companies: [], items: [], warnings: [], confident: false };

function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max).trimEnd();
}
const sentence = (s: string) => upperFirst(tidy(s));

export function parseCapture(text: string, input: CaptureInput): CapturePlan {
  if (!text.trim()) return { ...EMPTY, leftover: [] };
  if (text.length > MAX_CAPTURE_CHARS) return { ...EMPTY, leftover: [{ text: `${text.slice(0, 80)}…`, why: "That's too long to read in one go." }] };
  return new Reader(text, input).read();
}

class Reader extends Mentions {
  private readonly leftover: Leftover[] = [];
  private readonly warnings: PlanWarning[] = [];
  private lastDated: { date: string } | null = null;
  private about: CompanyRef | null = null;
  private readonly introducers = new Set<string>();
  private readonly titles = new Map<string, string>();

  /* ───────────── Reading ───────────── */

  read(): CapturePlan {
    this.linkEmployers();
    this.clauses.forEach((c, i) => this.readClause(c, this.moves.get(i)));
    this.settle();
    return this.plan();
  }

  /** "Jane Kim, CEO of Acme", "Maya from Benchmark", "Acme founder Jane Kim". */
  private linkEmployers(): void {
    const link = (person: string, company: string | undefined, title: string | undefined) => {
      const p = this.personOf(person);
      if (title && !this.titles.has(p.key)) this.titles.set(p.key, tidy(title));
      if (company && !this.worksAt.has(p.key)) this.worksAt.set(p.key, this.companyOf(company).key);
    };
    const after = new RegExp(String.raw`(?<p>${PERSON})(?:,|\s*\()?\s*(?:(?:who\s+is|who['’]s|is|the|our|their|new)\s+)*(?:(?<t>${TITLE})\b,?\s*)?(?:(?:at|from|of|for|@)\s+)(?<c>${COMPANY})`, "gi");
    const bracket = new RegExp(String.raw`(?<p>${PERSON})\s*\((?:(?<t>${TITLE}),?\s+)?(?<c>${COMPANY})\)`, "gi");
    const before = new RegExp(String.raw`(?<c>${COMPANY})(?:['’]s)?\s+(?<t>${TITLE}),?\s+(?<p>${PERSON})`, "gi");
    for (const re of [after, bracket, before]) for (const m of this.masked.matchAll(re)) link(m.groups!.p, m.groups!.c, m.groups!.t);
    for (const m of this.masked.matchAll(new RegExp(String.raw`(?<p>${PERSON}),\s+(?:the\s+|a\s+)?(?<t>${TITLE})(?=\s*(?:[,.;]|$))`, "gi"))) link(m.groups!.p, undefined, m.groups!.t);
  }

  private readClause(c: Clause, move: DealRead | undefined): void {
    const raw = this.raw(c);
    const companies = this.companiesIn(c.text);
    if (move) {
      const target = (move.mark ? this.companyOf(move.mark) : null) ?? this.about ?? (this.subject ? this.companyOfPerson(this.subject) : null);
      if (!target) return this.skip(raw);
      // A company already backed is moved only by name, never by a phrase that names none.
      if (!move.mark && this.fileOf(target)?.dealStage === "won") return this.skip(raw, "Which company?");
      this.about = target;
      for (const each of [target, ...(move.also ?? []).map(this.companyOf)]) {
        this.companyNews(each).move = { stage: move.stage, reason: move.reason, revisitOn: move.revisitOn, span: c };
      }
      if (move.rest) this.skip(move.rest);
      return;
    }
    const people = this.peopleIn(c.text);
    const facts = this.readFacts(c, companies);
    const handled = this.checkBack(c, raw, companies) || this.intro(c, raw) || this.waiting(c, raw) || this.reminder(c, raw) || this.promise(c, raw) || this.fact(c, raw);
    if (!handled && looksLikeAMove(c.text)) this.skip(raw);
    else if (!handled) this.conversation(c, raw, facts);
    for (const { ref } of people) if (!this.named.some((p) => p.key === ref.key)) this.named.push(ref);
    if (companies.length) this.about = companies[companies.length - 1];
    // Whoever made an intro is not what it is about: "intro from Paul; check back in March" is the new company's.
    else if (people.length === 1 && !this.introducers.has(people[0].ref.key)) this.about = this.companyOfPerson(people[0].ref) ?? this.about;
  }

  private skip(text: string, why?: string): void {
    this.leftover.push({ text: tidy(text), ...(why ? { why } : {}) });
  }

  /** What the clause says a company is. Returns whether it said anything. */
  private readFacts(c: Clause, companies: CompanyRef[]): boolean {
    const spoken = this.peopleIn(c.text)[0]?.ref ?? (PRONOUN.test(c.text) ? this.subject : null);
    const target = companies[companies.length - 1] ?? (spoken && this.companyOfPerson(spoken)) ?? this.about ?? (this.subject && this.companyOfPerson(this.subject));
    if (!target) return false;
    const owners = [...new Set((this.input.companies ?? []).flatMap((k) => (k.sector ? [k.sector] : [])))];
    const facts = factsIn(c.text, target.status !== "known", owners);
    if (!Object.keys(facts).length) return false;
    const news = this.companyNews(target);
    news.facts = { ...facts, ...news.facts };
    news.factSpan ??= c;
    return true;
  }

  /** Who a clause is addressed to: someone named, someone at a company, or a pronoun. */
  private addressee(c: Clause): PersonRef | null {
    const named = this.peopleIn(c.text).filter((p) => !isTopic(c.text, p.at));
    const pron = PRONOUN.exec(c.text);
    // "Owe her an intro to Marcus" is owed to her.
    if (named.length && !(pron && pron.index < named[0].at && this.pronoun(c.start + pron.index))) return named[0].ref;
    const co = COMPANY_REACHED.exec(c.text)?.groups?.c;
    const there = co ? this.personAt(this.companyOf(co)) : null;
    if (there) return there;
    return pron ? this.pronoun(c.start + pron.index) : null;
  }
  private anyone(): PersonRef | null {
    if (this.subject) return this.subject;
    const last = this.lastTalk();
    return (last && this.people.find((p) => p.key === last.who)) ?? this.named[0] ?? null;
  }
  private lastTalk = () => this.items.filter((i): i is Interaction => i.kind === "interaction").pop();

  private remind(who: PersonRef, flavor: "promise" | "reminder" | "waiting_on", reason: string, due: { date: string; phrase?: string } | null, span: Span, extra: { planNotPast?: boolean; joins?: boolean } = {}): void {
    this.items.push({
      kind: "reminder",
      who: who.key,
      flavor,
      reason: cutAtWord(reason, SUMMARY_MAX),
      dueOn: due?.date ?? addDays(this.today, DEFAULT_DAYS),
      ...(due?.phrase ? { datePhrase: due.phrase } : {}),
      ...(due || extra.joins ? {} : { assumedDate: true }),
      ...extra,
      span: { start: span.start, end: span.end },
    });
  }

  private checkBack(c: Clause, raw: string, companies: CompanyRef[]): boolean {
    const lead = CHECK_BACK.exec(c.text);
    if (!lead) return false;
    const day = checkBackDay(raw, this.today);
    const who = this.addressee(c);
    const target = companies[0] ?? (who && who.status !== "ambiguous" ? this.companyOfPerson(who) : null) ?? (who ? null : (this.about ?? (this.subject && this.companyOfPerson(this.subject))));
    const remind = () => {
      const to = who ?? (target && this.personAt(target)) ?? (target ? null : this.anyone());
      if (!to) return this.skip(raw, target ? `Who at ${target.label}?` : undefined);
      const words = raw.replace(/^(?:(?:i['’]ll|we['’]ll|i\s+will|let['’]s|need\s+to|and|to|will)\s+)+/i, "");
      this.remind(to, "reminder", sentence(without(words, day?.phrase)), day, c);
    };
    if (!target) remind();
    else this.companyNews(target).checkBack = { date: day?.date ?? null, span: c, remind };
    return true;
  }

  private intro(c: Clause, raw: string): boolean {
    const m = c.text;
    const byMe = INTRO.byMe.exec(m);
    if (byMe) {
      this.talk(this.personOf(byMe.groups!.a), "intro", c, raw);
      return true;
    }
    const direct = INTRO.aToB.exec(m);
    if (direct) {
      const a = direct.groups!.a ? this.personOf(direct.groups!.a) : this.pronoun(c.start + direct.index);
      if (!a) return false;
      this.introduce(a, this.personOf(direct.groups!.b), c, raw);
      return true;
    }
    const sent = INTRO.sentMe.exec(m);
    if (sent) {
      const a = sent.groups!.a ? this.personOf(sent.groups!.a) : this.pronoun(c.start + sent.index);
      if (!a) return false;
      this.credit(a, this.companyOf(sent.groups!.c), c, raw);
      return true;
    }
    const from = INTRO.from.exec(m);
    if (from) {
      const a = this.personOf(from.groups!.a);
      const here = this.peopleIn(m).find((p) => p.ref.key !== a.key)?.ref;
      const b = from.groups!.b ? this.personOf(from.groups!.b) : (here ?? this.named.find((p) => p.key !== a.key) ?? (this.subject && this.subject.key !== a.key ? this.subject : null));
      const alone = m.slice(0, from.index).trim() === "";
      const company = this.companiesIn(m)[0] ?? this.about;
      if (!alone) this.conversation(c, raw, true, a);
      if (b) this.introduce(a, b, c, alone ? raw : raw.slice(from.index));
      else if (company) this.credit(a, company, c, raw);
      else this.talk(a, "intro", c, raw);
      return true;
    }
    const us = INTRO.us.exec(m);
    if (us) {
      const a = this.personOf(us.groups!.a);
      const b = [...this.named].reverse().find((p) => p.key !== a.key) ?? (this.subject && this.subject.key !== a.key ? this.subject : null);
      if (b) this.introduce(a, b, c, raw);
      else this.talk(a, "intro", c, raw);
      return true;
    }
    const via = INTRO.via.exec(m);
    if (via && /\bmet\b|\b(?:call|coffee|lunch|meeting)\s+with\b/i.test(m)) {
      const a = this.personOf(via.groups!.a);
      this.conversation(c, raw, true, a);
      this.introduce(a, this.personOf(via.groups!.b), c, raw);
      return true;
    }
    const through = INTRO.companyVia.exec(m);
    if (through && !this.peopleIn(m).some((p) => p.ref.key !== this.personOf(through.groups!.a).key)) {
      this.credit(this.personOf(through.groups!.a), this.companyOf(through.groups!.c), c, raw);
      return true;
    }
    return false;
  }

  private introduce(a: PersonRef, b: PersonRef, c: Clause, raw: string): void {
    if (a.key === b.key) return;
    this.introducers.add(a.key);
    this.talk(a, "intro", c, raw, b);
    const company = this.companyOfPerson(b);
    if (company) this.companyNews(company).source ??= { who: a, byIntro: b.status !== "ambiguous", span: c };
  }

  /** "{A} sent me {Co}": with someone there in the sentence it is an intro to them. */
  private credit(a: PersonRef, company: CompanyRef, c: Clause, raw: string): void {
    this.introducers.add(a.key);
    const there = [...this.worksAt].find(([p, at]) => at === company.key && p !== a.key)?.[0];
    if (there) return this.introduce(a, this.people.find((p) => p.key === there)!, c, raw);
    this.companyNews(company).source ??= { who: a, byIntro: false, span: c };
  }

  private waiting(c: Clause, raw: string): boolean {
    const m = WAITING.exec(c.text);
    if (!m) return false;
    const { who, co, pron, what } = m.groups!;
    const ref = who ? this.personOf(who) : co ? this.personAt(this.companyOf(co)) : pron ? this.pronoun(c.start) : null;
    if (!ref) {
      this.skip(raw, co ? `Who at ${this.companyOf(co).label}?` : undefined);
      return true;
    }
    const due = suggestDueDate(raw, this.today);
    const words = tidy(without(raw.slice(raw.length - what.length), due?.phrase));
    this.remind(ref, "waiting_on", words, due, c);
    return true;
  }

  private reminder(c: Clause, raw: string): boolean {
    const m = REMIND.exec(c.text);
    const follow = !m && FOLLOW_UP.test(c.text);
    if (!m && !follow) return false;
    const due = suggestDueDate(raw, this.today);
    // "Follow up with Dana" and no day is a promise like any other.
    if (follow && !due) return false;
    const who = this.addressee(c) ?? this.anyone();
    if (!who) {
      this.skip(raw, "Who is this about?");
      return true;
    }
    const words = m ? raw.slice(raw.length - m.groups!.what.length) : raw.replace(/^(?:(?:i['’]ll|we['’]ll|i\s+will|need\s+to)\s+)/i, "");
    this.remind(who, "reminder", sentence(without(words, due?.phrase)), due, c);
    return true;
  }

  private promise(c: Clause, raw: string): boolean {
    const start = promiseStart(c.text);
    if (start === null) return false;
    const due = suggestDueDate(raw, this.today);
    const [company] = this.companiesIn(c.text);
    const who = this.addressee(c) ?? (company ? this.personAt(company) : this.anyone());
    if (!who) {
      this.skip(raw, company ? `Who at ${company.label}?` : "Who is this for?");
      return true;
    }
    const description = sentence(without(raw.slice(start), due?.phrase));
    const talk = this.items.filter((i): i is Interaction => i.kind === "interaction" && i.who === who.key).pop();
    if (talk) talk.followUps.push({ description: cutAtWord(description, 500), dueOn: due?.date ?? null, ...(due ? { duePhrase: due.phrase } : {}) });
    else {
      const joins = who.key.startsWith("q:") && who.candidates.every((x) => this.items.some((i) => i.kind === "interaction" && i.who === x.id));
      this.remind(who, "promise", description, due, c, joins ? { joins } : {});
    }
    return true;
  }

  private fact(c: Clause, raw: string): boolean {
    const m = FACT.exec(c.text);
    if (!m) return false;
    const who = this.peopleIn(c.text)[0]?.ref ?? (PRONOUN.test(c.text) ? this.pronoun(c.start) : this.subject);
    if (!who) this.skip(raw, "Who is this about?");
    else this.items.push({ kind: "fact", who: who.key, fact: tidy(raw.slice(raw.length - m.groups!.what.length)).slice(0, 500), span: { start: c.start, end: c.end } });
    return true;
  }

  /** Any other clause about someone: a conversation, or a word more about the one before it. */
  private conversation(c: Clause, raw: string, factsRead: boolean, except?: PersonRef): void {
    const type = contactType(c.text);
    const when = whenHappened(raw, this.today);
    const last = this.lastTalk();
    let who = this.peopleIn(c.text).filter((p) => !isTopic(c.text, p.at) && p.ref.key !== except?.key).map((p) => p.ref);
    const co = COMPANY_REACHED.exec(c.text)?.groups?.c;
    if (!who.length && co) {
      const there = this.personAt(this.companyOf(co));
      if (!there) return this.skip(raw, `Who at ${this.companyOf(co).label}?`);
      who = [there];
    }
    const reached = REACHED.exec(c.text);
    if (!who.length && reached) {
      const p = this.pronoun(c.start + reached.index);
      if (p) who = [p];
    }
    // "She loved the deck", "Talked about hiring": more about the conversation just written down.
    const adds = last && !when && (who.length ? type === null && who.every((p) => p.key === last.who) : !reached);
    if (adds && !(factsRead && !who.length)) {
      last.notes = [last.notes, sentence(raw)].filter(Boolean).join(". ");
      return;
    }
    if (!who.length && this.subject && (type || !last || when)) who = [this.subject];
    if (!who.length) {
      if (!factsRead) this.skip(raw);
      return;
    }
    if (when?.future) {
      for (const p of who) this.remind(p, "reminder", sentence(without(raw, when.phrase)), { date: when.date, phrase: when.phrase }, c, { planNotPast: true });
      return;
    }
    for (const p of who) {
      this.tickOff(p, c, raw);
      this.talk(p, type ?? "meeting", c, raw, undefined, type === null);
    }
  }

  private tickOff(p: PersonRef, c: Clause, raw: string): void {
    if (!p.personId) return;
    const names = [p.label ?? "", this.known(p)?.preferredName ?? ""];
    const target = tickedOff(raw, this.input.open.filter((o) => o.personId === p.personId), names);
    if (target && !this.items.some((i) => i.kind === "complete" && i.target.id === target.id)) {
      this.items.push({ kind: "complete", who: p.key, target, span: { start: c.start, end: c.end } });
    }
  }

  private talk(p: PersonRef, type: Interaction["type"], c: Clause, raw: string, introduced?: PersonRef, assumedType = false): void {
    const when = whenHappened(raw, this.today);
    const occurredOn = when && !when.future ? when.date : (this.lastDated?.date ?? this.today);
    if (when && !when.future) this.lastDated = { date: when.date };
    // "Log a call with Dana" is an instruction about the call, not its name.
    const said = raw.replace(/^\s*(?:please\s+)?(?:log|record|note)\s+(?:(?:a|an|the|my|that)\s+)?(?=\S)/i, "");
    const whole = sentence(without(said, when?.phrase)) || sentence(raw);
    const summary = cutAtWord(whole, SUMMARY_MAX);
    this.items.push({
      kind: "interaction",
      who: p.key,
      type,
      occurredOn,
      ...(when && !when.future ? { datePhrase: when.phrase } : {}),
      summary,
      ...(summary.length < whole.length ? { notes: whole } : {}),
      ...(introduced ? { introducedWho: introduced.key } : {}),
      followUps: [],
      ...(assumedType ? { assumedType: true } : {}),
      span: { start: c.start, end: c.end },
    });
  }

  /* ───────────── Putting it together ───────────── */

  private settle(): void {
    for (const [personKey, companyKey] of this.worksAt) {
      const p = this.people.find((x) => x.key === personKey);
      const c = this.companies.find((x) => x.key === companyKey);
      if (!p || !c || p.status === "ambiguous") continue;
      const file = this.known(p);
      if (file?.companyId) {
        if (file.companyId !== c.companyId) this.warnings.push({ code: "left_alone", text: `${file.fullName} is at ${file.company} on file; I left that alone.` });
        continue;
      }
      if (file && this.fileOf(c)?.archived) continue;
      const title = this.titles.get(personKey) ?? "";
      const news = this.companyNews(c);
      news.employs = true;
      news.founder ||= /founder/i.test(title);
      news.investor ||= /\b(?:partner|principal|gp|investor|associate|managing)\b/i.test(title);
      if (file) this.items.unshift({ kind: "employer", who: p.key, company: c.key, span: p.span ?? c.span });
    }
    for (const i of this.items) {
      if (i.kind !== "interaction" || (i.type !== "meeting" && i.type !== "call")) continue;
      const p = this.people.find((x) => x.key === i.who);
      const c = p && this.companyOfPerson(p);
      if (c && this.news.has(c.key)) this.news.get(c.key)!.spoke = true;
    }
    const works = (p: PersonRef) => this.worksAt.get(p.key) ?? this.known(p)?.companyId ?? undefined;
    const cues = new Set<string>();
    for (const news of this.news.values()) {
      const { items, warnings, dealCue } = settleCompany(news, this.fileOf(news.ref), this.today, works);
      this.items.push(...items);
      this.warnings.push(...warnings);
      if (dealCue) cues.add(news.ref.key);
    }
    for (const p of this.people) {
      if (!p.newPerson) continue;
      const title = this.titles.get(p.key);
      const company = this.companies.find((c) => c.key === this.worksAt.get(p.key));
      const roles: Role[] = [];
      if (title && (/founder/i.test(title) || (/^(?:ceo|cto)\b/i.test(title) && company && cues.has(company.key)))) roles.push("founder");
      else if (title && /^investor$/i.test(title)) roles.push("co_investor");
      p.newPerson = { ...p.newPerson, ...(company ? { company: company.label } : {}), ...(title ? { title: upperFirst(title) } : {}), ...(roles.length ? { roles } : {}) };
    }
  }

  private plan(): CapturePlan {
    for (const i of this.items) {
      if (i.kind === "interaction" && i.assumedType) this.warnings.push({ code: "assumed_type", text: "I read this as a meeting" });
      if (i.kind === "reminder" && i.assumedDate) this.warnings.push({ code: "assumed_date", text: `no date given: I'll use ${i.dueOn}` });
      if (i.kind === "reminder" && i.planNotPast) this.warnings.push({ code: "plan_not_past", text: "That hasn't happened yet, so it's a reminder" });
    }
    const used = new Set<string>();
    for (const i of this.items) {
      if ("who" in i) used.add(i.who);
      if (i.kind === "interaction" && i.introducedWho) used.add(i.introducedWho);
      if (i.kind === "deal" && i.source) used.add(i.source);
    }
    for (const p of this.people) if (used.has(p.key) && p.key.startsWith("q:")) p.candidates.forEach((c) => used.add(c.id));
    const people = this.people.filter((p) => used.has(p.key));
    for (const p of people) if (p.status === "maybe" && p.candidates.length) this.warnings.push({ code: "typo", text: `Did you mean ${p.candidates[0].label}?` });
    const companies = this.companies.filter((c, n, all) => all.findIndex((x) => x.key === c.key) === n && (c.status === "maybe" || this.items.some((i) => "company" in i && i.company === c.key)));
    const confident =
      this.items.length > 0 &&
      people.every((p) => p.status === "known" || (p.status === "new" && p.newPerson!.fullName.includes(" "))) &&
      companies.every((c) => c.status !== "maybe") &&
      this.warnings.length === 0 &&
      this.leftover.length === 0;
    return { people, companies, items: this.items, leftover: this.leftover, warnings: this.warnings, confident };
  }
}

