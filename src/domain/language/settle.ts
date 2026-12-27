import { DEAL_STAGE_LABELS, type DealStage } from "@/domain/enums";
import { TRACKING_DEFAULT_DAYS } from "@/domain/deal-steps";
import { addDays } from "@/lib/time";
import type { CompanyFacts, CompanyRef, KnownCompany, PersonRef, PlanItem, PlanWarning, Span } from "./types";

/**
 * What a sentence does to each company it names, once every clause is read
 * (spec 0006 section 6): the fields to write, the deal's move, and who sent it.
 * The rules of spec 0007 decide what a deal may do.
 */

export interface CompanyNews {
  ref: CompanyRef;
  facts: CompanyFacts;
  factSpan?: Span;
  /** A stage phrase. */
  move?: { stage: DealStage; reason?: string; revisitOn?: string; span: Span };
  /** "Check back" with the day it names, if any. */
  checkBack?: { date: string | null; span: Span; remind: () => void };
  /** Who the words say sent it; `byIntro` when an intro in this plan records it. */
  source?: { who: PersonRef; byIntro: boolean; span: Span };
  /** Named as someone's employer, so it is written even with nothing else said of it. */
  employs: boolean;
  /** Someone new there is a founder, or an investor. */
  founder: boolean;
  investor: boolean;
  /** A meeting or call with someone there is in this plan. */
  spoke: boolean;
}

/** From this many days out, "check back" is about the deal; sooner, it is a reminder. */
export const TRACKING_FROM_DAYS = 30;
const CAN_PARK: readonly (DealStage | null)[] = [null, "new", "met", "tracking"];

export interface Settled {
  items: PlanItem[];
  warnings: PlanWarning[];
  /** The sentence is about a deal here, so a CEO or CTO is one of its founders. */
  dealCue: boolean;
}

const leftAlone = (text: string): PlanWarning => ({ code: "left_alone", text });

export function settleCompany(news: CompanyNews, file: KnownCompany | undefined, today: string, worksAt: (who: PersonRef) => string | undefined): Settled {
  const { ref } = news;
  // A fund's "seed" is what it backs, not what it is raising.
  const facts: CompanyFacts = !file && news.investor ? { ...(news.facts.sector ? { sector: news.facts.sector } : {}) } : news.facts;
  const none: Settled = { items: [], warnings: [], dealCue: false };
  const said = Object.keys(facts).length > 0 || news.move || news.checkBack || news.source;
  if (file?.archived) {
    news.checkBack?.remind();
    return said || news.employs ? { ...none, warnings: [leftAlone(`${file.name} is archived. Restore it first.`)] } : none;
  }
  const span = news.factSpan ?? news.move?.span ?? news.source?.span ?? ref.span;
  // An investor or an LP is not a company to invest in, whatever the sentence says beside it.
  if (file && (file.kind === "investor" || file.kind === "lp")) {
    news.checkBack?.remind();
    return news.move ? { ...none, warnings: [leftAlone(`${file.name} is not a startup in your book; I left that alone.`)] } : none;
  }
  const items: PlanItem[] = [];
  const warnings: PlanWarning[] = [];
  const from = file?.dealStage ?? null;
  const today30 = addDays(today, TRACKING_FROM_DAYS);

  const mayPark = !news.move && CAN_PARK.includes(from) && (file ? file.kind === "startup" : !news.investor);
  const parks = news.checkBack && mayPark && (news.checkBack.date === null || news.checkBack.date >= today30);
  if (news.checkBack && !parks && news.move?.stage !== "tracking") news.checkBack.remind();

  const dealCue = Boolean(facts.round || facts.raisingUsd !== undefined || news.move || news.checkBack) && !(file === undefined && news.investor);
  const startup = file ? file.kind === "startup" : dealCue || news.founder || (news.source !== undefined && !news.source.byIntro);

  /* Fields. */
  const set: CompanyFacts = {};
  const was: CompanyFacts = {};
  if (!file) set.kind = startup ? "startup" : news.investor ? "investor" : "other";
  if (facts.round && facts.round !== file?.round) {
    set.round = facts.round;
    if (file?.round) was.round = file.round;
  }
  if (facts.raisingUsd !== undefined && facts.raisingUsd !== file?.raisingUsd) {
    set.raisingUsd = facts.raisingUsd;
    if (file?.raisingUsd != null) was.raisingUsd = file.raisingUsd;
  }
  if (facts.sector && !file?.sector) set.sector = facts.sector;
  if ((!file && (said || news.employs)) || (file && Object.keys(set).length)) items.push({ kind: "company", company: ref.key, set, was, span });

  /* Who sent it. Never someone there, and never in place of who is on file. */
  let source = startup || (file && news.move) ? news.source : undefined;
  if (source && (worksAt(source.who) === ref.key || (file && source.who.personId && worksAt(source.who) === file.id))) source = undefined;
  if (source && file?.source) {
    if (file.source.id !== source.who.personId) warnings.push(leftAlone(`${file.source.name} already sent you ${file.name}; I left that alone.`));
    source = undefined;
  }

  /* The deal. */
  let stage: DealStage | null = from;
  let revisitOn: string | undefined;
  let assumedDate: boolean | undefined;
  if (news.move || parks) {
    stage = news.move?.stage ?? "tracking";
    if (stage === "tracking") {
      const day = news.move?.revisitOn ?? news.checkBack?.date;
      revisitOn = day ?? (from === "tracking" && file?.revisitOn ? file.revisitOn : addDays(today, TRACKING_DEFAULT_DAYS));
      // "Too early" by itself takes the usual 90 days; a check-back that names no day is a guess, and says so.
      if (!day && from !== "tracking") assumedDate = true;
    }
  } else if (from === null && file?.kind !== "portfolio" && startup && (dealCue || source)) stage = news.spoke ? "met" : "new";

  const changes = stage !== from || source || (stage === "tracking" && revisitOn !== file?.revisitOn) || (stage === from && news.move?.reason);
  if (stage && changes) {
    items.push({
      kind: "deal",
      company: ref.key,
      stage,
      from,
      ...(revisitOn ? { revisitOn } : {}),
      ...(assumedDate ? { assumedDate } : {}),
      ...(news.move?.reason ? { passReason: news.move.reason } : {}),
      ...(source ? { source: source.who.key, ...(source.byIntro ? { byIntro: true } : {}) } : {}),
      span: news.move?.span ?? (parks ? news.checkBack!.span : span),
    });
  } else if (news.move && from) warnings.push(leftAlone(`${file!.name} is already at ${DEAL_STAGE_LABELS[from]}.`));
  if (assumedDate) warnings.push({ code: "assumed_date", text: `no date given: I'll use ${revisitOn}` });
  return { items, warnings, dealCue };
}
