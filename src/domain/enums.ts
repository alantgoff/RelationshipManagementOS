/**
 * Shared enum definitions used by the DB schema, zod validators, and UI. A
 * list with labels is read off them, in the order they are written. A Postgres
 * enum only grows at the end, so a new value goes last.
 */

export const keysOf = <T extends string>(labels: Record<T, string>) => Object.keys(labels) as [T, ...T[]];

export const ROLE_LABELS = {
  friend: "Friend",
  family: "Family",
  mentor: "Advisor",
  prospective_lp: "Prospective LP",
  committed_lp: "Committed LP",
  deal_source: "Deal source",
  founder: "Founder",
  co_investor: "Investor",
  service_provider: "Service provider",
  other: "Other",
  // Added by spec 0007, so last here; the order shown is ROLE_ORDER.
  operator: "Operator",
  corporate: "Corporate",
};
export type Role = keyof typeof ROLE_LABELS;
export const ROLES = keysOf(ROLE_LABELS);

/** The order every role list and picker uses: the job first, personal ties last (spec 0007). */
export const ROLE_ORDER: readonly Role[] = [
  "founder",
  "co_investor",
  "deal_source",
  "prospective_lp",
  "committed_lp",
  "operator",
  "corporate",
  "mentor",
  "service_provider",
  "friend",
  "family",
  "other",
];

export const LP_STAGE_LABELS = {
  identified: "Identified",
  intro_made: "Intro made",
  first_meeting: "First meeting",
  data_room: "Data room",
  soft_commit: "Soft commit",
  committed: "Committed",
  passed: "Passed",
};
export type LpStage = keyof typeof LP_STAGE_LABELS;
export const LP_STAGES = keysOf(LP_STAGE_LABELS);

/** What a company is to the owner (spec 0007). */
export const COMPANY_KIND_LABELS = {
  startup: "Startup",
  portfolio: "Portfolio",
  investor: "Investor",
  lp: "LP",
  other: "Other",
};
export type CompanyKind = keyof typeof COMPANY_KIND_LABELS;
export const COMPANY_KINDS = keysOf(COMPANY_KIND_LABELS);

export const ROUND_LABELS = {
  pre_seed: "Pre-seed",
  seed: "Seed",
  series_a: "Series A",
  series_b: "Series B",
  growth: "Growth",
};
export type Round = keyof typeof ROUND_LABELS;
export const ROUNDS = keysOf(ROUND_LABELS);

/** A startup's deal, in pipeline order; the last four are where a deal rests (spec 0007 section 2). */
export const DEAL_STAGE_LABELS = {
  new: "New",
  met: "Met",
  diligence: "Diligence",
  partner_meeting: "Partner meeting",
  term_sheet: "Term sheet",
  won: "Invested",
  passed: "Passed",
  lost: "Lost",
  tracking: "Tracking",
};
export type DealStage = keyof typeof DEAL_STAGE_LABELS;
export const DEAL_STAGES = keysOf(DEAL_STAGE_LABELS);

/** Deals still being worked, in the order a deal moves through them. */
export const OPEN_DEAL_STAGES: readonly DealStage[] = ["new", "met", "diligence", "partner_meeting", "term_sheet"];

export const DEAL_SOURCE_QUALITIES = ["unknown", "low", "medium", "high"] as const;
export type DealSourceQuality = (typeof DEAL_SOURCE_QUALITIES)[number];

export const INTERACTION_TYPE_LABELS = {
  call: "Call",
  meeting: "Meeting",
  email: "Email",
  message: "Message",
  intro: "Intro",
  event: "Event",
  note: "Note",
};
export type InteractionType = keyof typeof INTERACTION_TYPE_LABELS;
export const INTERACTION_TYPES = keysOf(INTERACTION_TYPE_LABELS);

export const HEALTH_LABELS = {
  no_cadence: "No cadence",
  never: "Never contacted",
  fresh: "Fresh",
  warm: "Warm",
  due: "Due",
  cold: "Cold",
};
export type Health = keyof typeof HEALTH_LABELS;
export const HEALTH_STATES = keysOf(HEALTH_LABELS);

/** What a company needs (spec 0008): the kind decides who usually helps. */
export const ASK_KIND_LABELS = {
  hire: "A hire",
  customer: "A customer or partner",
  investor: "Investors",
  advice: "Advice",
  other: "Something else",
};
export type AskKind = keyof typeof ASK_KIND_LABELS;
export const ASK_KINDS = keysOf(ASK_KIND_LABELS);

export const ASK_STATUSES = ["open", "done", "dropped"] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

/** Where someone stands on an ask, in the order an intro moves (spec 0008). */
export const CANDIDATE_STATE_LABELS = {
  idea: "Idea",
  asked: "Asked",
  introduced: "Introduced",
  helped: "Helped",
  no_fit: "No fit",
};
export type CandidateState = keyof typeof CANDIDATE_STATE_LABELS;
export const CANDIDATE_STATES = keysOf(CANDIDATE_STATE_LABELS);

/** What the one-tap move to each state says: the thing the owner has just done, or just heard. */
export const CANDIDATE_MOVE_LABELS: Record<CandidateState, string> = {
  idea: "Back to idea",
  asked: "Asked them",
  introduced: "Intro made",
  helped: "They helped",
  no_fit: "No fit",
};

/** Where a one-tap move takes a candidate next; null where they rest. */
export const CANDIDATE_NEXT: Record<CandidateState, CandidateState | null> = {
  idea: "asked",
  asked: "introduced",
  introduced: "helped",
  helped: null,
  no_fit: null,
};
