/** Shared enum definitions used by the DB schema, zod validators, and UI. */

export const ROLES = [
  "friend",
  "family",
  "mentor",
  "prospective_lp",
  "committed_lp",
  "deal_source",
  "founder",
  "co_investor",
  "service_provider",
  "other",
  // Added by spec 0007; a Postgres enum only grows at the end, so display order is ROLE_ORDER.
  "operator",
  "corporate",
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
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
  operator: "Operator",
  corporate: "Corporate",
};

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

export const LP_STAGES = [
  "identified",
  "intro_made",
  "first_meeting",
  "data_room",
  "soft_commit",
  "committed",
  "passed",
] as const;
export type LpStage = (typeof LP_STAGES)[number];

export const LP_STAGE_LABELS: Record<LpStage, string> = {
  identified: "Identified",
  intro_made: "Intro made",
  first_meeting: "First meeting",
  data_room: "Data room",
  soft_commit: "Soft commit",
  committed: "Committed",
  passed: "Passed",
};

/** What a company is to the owner (spec 0007). */
export const COMPANY_KINDS = ["startup", "portfolio", "investor", "lp", "other"] as const;
export type CompanyKind = (typeof COMPANY_KINDS)[number];

export const COMPANY_KIND_LABELS: Record<CompanyKind, string> = {
  startup: "Startup",
  portfolio: "Portfolio",
  investor: "Investor",
  lp: "LP",
  other: "Other",
};

export const ROUNDS = ["pre_seed", "seed", "series_a", "series_b", "growth"] as const;
export type Round = (typeof ROUNDS)[number];

export const ROUND_LABELS: Record<Round, string> = {
  pre_seed: "Pre-seed",
  seed: "Seed",
  series_a: "Series A",
  series_b: "Series B",
  growth: "Growth",
};

/** A startup's deal, in pipeline order; the last four are where a deal rests (spec 0007 section 2). */
export const DEAL_STAGES = [
  "new",
  "met",
  "diligence",
  "partner_meeting",
  "term_sheet",
  "won",
  "passed",
  "lost",
  "tracking",
] as const;
export type DealStage = (typeof DEAL_STAGES)[number];

export const DEAL_STAGE_LABELS: Record<DealStage, string> = {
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

/** Deals still being worked, in the order a deal moves through them. */
export const OPEN_DEAL_STAGES: readonly DealStage[] = ["new", "met", "diligence", "partner_meeting", "term_sheet"];

export const DEAL_SOURCE_QUALITIES = ["unknown", "low", "medium", "high"] as const;
export type DealSourceQuality = (typeof DEAL_SOURCE_QUALITIES)[number];

export const INTERACTION_TYPES = [
  "call",
  "meeting",
  "email",
  "message",
  "intro",
  "event",
  "note",
] as const;
export type InteractionType = (typeof INTERACTION_TYPES)[number];

export const INTERACTION_TYPE_LABELS: Record<InteractionType, string> = {
  call: "Call",
  meeting: "Meeting",
  email: "Email",
  message: "Message",
  intro: "Intro",
  event: "Event",
  note: "Note",
};

export const HEALTH_STATES = ["no_cadence", "never", "fresh", "warm", "due", "cold"] as const;
export type Health = (typeof HEALTH_STATES)[number];

export const HEALTH_LABELS: Record<Health, string> = {
  no_cadence: "No cadence",
  never: "Never contacted",
  fresh: "Fresh",
  warm: "Warm",
  due: "Due",
  cold: "Cold",
};

/** What a company needs (spec 0008): the kind decides who usually helps. */
export const ASK_KINDS = ["hire", "customer", "investor", "advice", "other"] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export const ASK_KIND_LABELS: Record<AskKind, string> = {
  hire: "A hire",
  customer: "A customer or partner",
  investor: "Investors",
  advice: "Advice",
  other: "Something else",
};

export const ASK_STATUSES = ["open", "done", "dropped"] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

/** Where someone stands on an ask, in the order an intro moves (spec 0008). */
export const CANDIDATE_STATES = ["idea", "asked", "introduced", "helped", "no_fit"] as const;
export type CandidateState = (typeof CANDIDATE_STATES)[number];

export const CANDIDATE_STATE_LABELS: Record<CandidateState, string> = {
  idea: "Idea",
  asked: "Asked",
  introduced: "Introduced",
  helped: "Helped",
  no_fit: "No fit",
};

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
