import type { CompanyKind, DealStage, InteractionType, Role, Round } from "@/domain/enums";

/**
 * The contract between the reader, the surfaces that show its reading and the
 * code that saves it (spec 0006). Pure data: nothing here touches the database.
 *
 * The modules beside this file export:
 *   capture.ts    parseCapture(text, input): CapturePlan
 *   resolve.ts    resolvePlan(plan, choices): ConfirmedPlan | { missing: string[] }
 *   describe.ts   describePlan(plan, today): PreviewLine[]
 *   when.ts       whenHappened(clause, today): WhenHit | null
 *   names.ts      findPeople(text, input): PersonRef[]
 *   companies.ts  findCompanies(text, companies, choices?): CompanyRef[]
 *   questions.ts  readQuestion(text, people): Question | null
 */

/** One of the owner's people, as the reader needs them. */
export interface KnownPerson {
  id: string;
  fullName: string;
  preferredName: string | null;
  company: string | null;
  companyId: string | null;
  lastInteractionAt: Date | null;
}

/** One of the owner's companies, with its deal (spec 0007), as the reader needs them. */
export interface KnownCompany {
  id: string;
  name: string;
  kind: CompanyKind;
  round: Round | null;
  sector: string | null;
  raisingUsd: number | null;
  dealStage: DealStage | null;
  revisitOn: string | null;
  /** Who sent the deal. */
  source: { id: string; name: string } | null;
  archived: boolean;
}

/** An open promise or reminder the owner could be ticking off. */
export interface OpenItem {
  table: "follow_up" | "reminder";
  id: string;
  personId: string;
  text: string;
  /** YYYY-MM-DD in the owner's zone; null for a promise with no date. */
  dueOn: string | null;
}

/** [start, end) into the text that was read. */
export interface Span {
  start: number;
  end: number;
}

/** known: one of the owner's people. ambiguous: several could be meant. maybe: a near match, or a new person. new: someone to add. */
export type RefStatus = "known" | "ambiguous" | "maybe" | "new";

export interface PersonRef {
  /** "p1", "p2", … in order of first mention; items point at people by key. */
  key: string;
  /** The name as written ("Priya"); empty for the person a page is about. */
  mention: string;
  span: Span | null;
  status: RefStatus;
  /** known: the person, and their full name. */
  personId?: string;
  label?: string;
  /** ambiguous: who it could be, most recent contact first. maybe: the near match. Labels are "Full name" or "Full name (Company)". */
  candidates: { id: string; label: string }[];
  /** new, maybe: who would be added. */
  newPerson?: NewPerson;
}

export interface NewPerson {
  fullName: string;
  company?: string;
  /** As written: "CEO". */
  title?: string;
  /** Only roles the words name: "founder", "investor at", or CEO and CTO beside a deal. */
  roles?: Role[];
}

export interface CompanyRef {
  /** "c1", "c2", … in order of first mention. */
  key: string;
  mention: string;
  span: Span;
  /** maybe: one edit away from a company the owner has. */
  status: "known" | "maybe" | "new";
  companyId?: string;
  /** The company's own spelling, or the name as written for a new one. */
  label: string;
  /** maybe: the near match. */
  candidate?: { id: string; label: string };
}

/** What the words say a company is. Only what they name is set. */
export interface CompanyFacts {
  kind?: CompanyKind;
  round?: Round;
  sector?: string;
  raisingUsd?: number;
}

export interface PlanFollowUp {
  description: string;
  /** YYYY-MM-DD, or null when the words name no day. */
  dueOn: string | null;
  /** The words the date was read from. */
  duePhrase?: string;
}

/** Every item names its person by ref key and the part of the text it was read from. */
export type PlanItem =
  | {
      kind: "interaction";
      who: string;
      type: InteractionType;
      /** YYYY-MM-DD, never after today. */
      occurredOn: string;
      datePhrase?: string;
      summary: string;
      notes?: string;
      /** type "intro" only: the person `who` introduced the owner to. */
      introducedWho?: string;
      followUps: PlanFollowUp[];
      /** No type word was found; read as a meeting. */
      assumedType?: boolean;
      span: Span;
    }
  | {
      kind: "reminder";
      who: string;
      /** promise: the owner's, with no conversation to hang it on. waiting_on: something the other person said they would do. */
      flavor: "promise" | "reminder" | "waiting_on";
      reason: string;
      dueOn: string;
      datePhrase?: string;
      /** No day was named; a week from today was used. */
      assumedDate?: boolean;
      /** promise: made to one of several people talked to, so it joins that conversation, date or none, once the owner says whose it is. */
      joins?: boolean;
      /** Written like a conversation, on a day that has not come. */
      planNotPast?: boolean;
      span: Span;
    }
  | { kind: "complete"; who: string; target: OpenItem; span: Span }
  | { kind: "fact"; who: string; fact: string; span: Span }
  /** `was`: what each replaced field held. A company that is new is written even with nothing else said of it. */
  | { kind: "company"; company: string; set: CompanyFacts; was: CompanyFacts; span: Span }
  /** Someone already in the app, with no company on file, works at this one. */
  | { kind: "employer"; who: string; company: string; span: Span }
  | {
      kind: "deal";
      company: string;
      /** Where the deal goes; the same as `from` when only who sent it is new. */
      stage: DealStage;
      /** The stage on file when this was read; null starts a deal. */
      from: DealStage | null;
      /** tracking: YYYY-MM-DD. */
      revisitOn?: string;
      /** No day was named; 90 days was used. */
      assumedDate?: boolean;
      passReason?: string;
      /** Who sent it, by ref key. */
      source?: string;
      /** The sender is recorded by the intro in this plan, as logging one does. */
      byIntro?: boolean;
      span: Span;
    };

/** A clause nothing was read from, as written, and why when there is something to say. */
export interface Leftover {
  text: string;
  why?: string;
}

export interface PlanWarning {
  /** left_alone: the words differ from what is on file, and the file stands. */
  code: "assumed_type" | "assumed_date" | "plan_not_past" | "typo" | "left_alone";
  text: string;
}

export interface CapturePlan {
  people: PersonRef[];
  companies: CompanyRef[];
  items: PlanItem[];
  leftover: Leftover[];
  warnings: PlanWarning[];
  /** Safe to save without asking: something was read, everyone is known (or new with a full name), nothing assumed, nothing left over. */
  confident: boolean;
}

export interface CaptureInput {
  /** YYYY-MM-DD in the owner's zone. */
  today: string;
  people: KnownPerson[];
  companies?: KnownCompany[];
  open: OpenItem[];
  /** The person whose page the box is on; sentences there need no name. */
  subjectId?: string;
  /** The owner's answer for a company that was a near match, by its name as written: that company's id, or "new". */
  companyChoices?: Record<string, string>;
}

/** The owner's answer for a ref that needed one: one of their people, someone else in the sentence, or someone new by this name. */
export type PlanChoice = { personId: string } | { ref: string } | { create: { fullName: string } };
export type PlanChoices = Record<string, PlanChoice>;

export interface ConfirmedPerson {
  key: string;
  /** Exactly one of these is set. */
  personId?: string;
  create?: NewPerson;
  /** The name to show. */
  label: string;
}

export interface ConfirmedCompany {
  key: string;
  /** Unset for a company to add by the name in `label`. */
  companyId?: string;
  label: string;
}

/** A plan with every person settled: what gets saved, exactly. */
export interface ConfirmedPlan {
  people: ConfirmedPerson[];
  companies: ConfirmedCompany[];
  items: PlanItem[];
}

export interface PreviewLine {
  /** The line as every surface words it (spec 0006 §1). */
  text: string;
  /** The owner's words it was read from. */
  from?: string;
  /** A question the owner must answer before saving. */
  ask?: { key: string; kind: "which" | "did_you_mean" | "new_name" | "company"; options: { id: string; label: string }[]; /** The name to offer for someone new. */ name?: string };
  /** unread: a clause nothing was read from. */
  tone?: "plain" | "unread";
}

export interface WhenHit {
  /** YYYY-MM-DD. */
  date: string;
  phrase: string;
  span: Span;
  /** "last week", "a few days ago". */
  approx: boolean;
  /** The words name a day after today: a plan, not a conversation. */
  future: boolean;
}

/** A sentence that asks rather than tells: never saved. */
export type Question = { kind: "this_week" } | { kind: "person"; personId: string } | { kind: "unknown" };
