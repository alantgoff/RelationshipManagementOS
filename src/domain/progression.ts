/**
 * The guided ramp (spec 0003): the app starts with a few actions and grows,
 * level by level, as the owner uses it, like a game unlocking new tools. A
 * level becomes unlockable when its goals (counted from the owner's own data)
 * are met, and unlocks when the owner presses Unlock, so even a data-rich
 * account learns one step at a time. Levels never go backwards, and "show
 * everything" skips the ramp. Gating is presentation only.
 */

export const FEATURES = [
  /** Follow-ups (promises) on logged touchpoints, and the open follow-ups list. */
  "followUps",
  /** Reminders on a person, and the reminders list. */
  "reminders",
  /** Roles (friend, LP, founder…) on people, role chips and the role filter. */
  "roles",
  /** Profile details beyond name and cadence: contact info, company, title, location, how we met, notes, tags. */
  "details",
  /** Interaction types beyond the basic ones, and notes on a touchpoint. */
  "richLogging",
  /** People search, filters and sort. */
  "peopleFilters",
  /** Archive and restore people, and the archived list. */
  "archive",
  /** A custom cadence in days, and per-role default cadences in Settings. */
  "customCadence",
  /** CSV import. */
  "import",
  /** LP stage, commitments and the LP board. */
  "lpPipeline",
  /** Deal-source quality. */
  "dealSources",
  /** Intros: the intro type, who was introduced, intro counts. */
  "intros",
  /** The iMessage agent's settings and what it knows. */
  "agent",
  /** Settings page: timezone and export. */
  "settings",
] as const;
export type Feature = (typeof FEATURES)[number];
export type FeatureFlags = Record<Feature, boolean>;

/** What progress goals are counted from. */
export interface ProgressStats {
  /** People not archived. */
  people: number;
  /** People not archived with a cadence. */
  peopleWithCadence: number;
  /** Interactions logged. */
  interactions: number;
  /** Follow-ups plus reminders created. */
  promises: number;
  /** Follow-ups plus reminders completed. */
  promisesKept: number;
  /** People not archived with at least one role. */
  peopleWithRoles: number;
  /** People with an LP stage, a deal-source quality, or an intro logged. */
  fundSignals: number;
}

export interface Goal {
  label: string;
  stat: keyof ProgressStats;
  target: number;
}

export interface Level {
  number: number;
  name: string;
  /** One line on the unlock card. */
  tagline: string;
  /** Features that appear at this level. */
  unlocks: Feature[];
  /** Shown once after unlocking: what's new and where to find it. */
  whatsNew: string[];
  /** Goals that make this level unlockable (none for level 1). */
  goals: Goal[];
}

export const LEVELS: Level[] = [
  {
    number: 1,
    name: "Getting started",
    tagline: "Add the people who matter and log when you talk.",
    unlocks: [],
    whatsNew: [],
    goals: [],
  },
  {
    number: 2,
    name: "Promises",
    tagline: "Never drop a promise: note what you owe people and get reminded.",
    unlocks: ["followUps", "reminders"],
    whatsNew: [
      "When you log a touchpoint, add what you promised (\"send the deck\") and when.",
      "Set a reminder on anyone's page.",
      "Both show up on Today until you tick them off.",
    ],
    goals: [
      { label: "Add 3 people you want to keep close", stat: "peopleWithCadence", target: 3 },
      { label: "Log 3 touchpoints", stat: "interactions", target: 3 },
    ],
  },
  {
    number: 3,
    name: "Know who's who",
    tagline: "Roles, details and search, for a network that's growing.",
    unlocks: ["roles", "details", "richLogging", "peopleFilters", "archive", "customCadence", "import", "settings"],
    whatsNew: [
      "Give people roles (friend, founder, prospective LP…) and filter Today by role.",
      "Add contact details, notes and tags; pick any cadence in days.",
      "Search and sort People, archive anyone you no longer track, and import a CSV.",
    ],
    goals: [
      { label: "Note 1 promise or reminder", stat: "promises", target: 1 },
      { label: "Log 6 touchpoints", stat: "interactions", target: 6 },
    ],
  },
  {
    number: 4,
    name: "Your fund",
    tagline: "Track LPs through the raise, rate deal sources, count intros.",
    unlocks: ["lpPipeline", "dealSources", "intros"],
    whatsNew: [
      "Prospective LPs get a stage and a commitment; People has an LP board.",
      "Deal sources get a quality rating.",
      "Log intros: who introduced whom, counted on both people.",
    ],
    goals: [
      { label: "Give 3 people a role", stat: "peopleWithRoles", target: 3 },
      { label: "Keep track of 8 people", stat: "people", target: 8 },
    ],
  },
  {
    number: 5,
    name: "Your assistant",
    tagline: "Text it instead of clicking: an iMessage agent that keeps up with you.",
    unlocks: ["agent"],
    whatsNew: [
      "Connect your phone in Settings and text what happened (\"coffee with Priya, send her the deck Friday\").",
      "It logs, reminds and drafts messages you send yourself, and sends a morning brief.",
    ],
    goals: [
      { label: "Set an LP stage, rate a deal source or log an intro", stat: "fundSignals", target: 1 },
      { label: "Log 12 touchpoints", stat: "interactions", target: 12 },
    ],
  },
];

export const MAX_LEVEL = LEVELS.length;

/** Every feature, on or off, for an owner at `level` (or all on). */
export function featuresAt(level: number, showAll = false): FeatureFlags {
  const on = new Set<Feature>(showAll ? FEATURES : LEVELS.filter((l) => l.number <= level).flatMap((l) => l.unlocks));
  return Object.fromEntries(FEATURES.map((f) => [f, on.has(f)])) as FeatureFlags;
}

export interface GoalProgress {
  label: string;
  current: number;
  target: number;
  done: boolean;
}

export interface NextLevel {
  level: Level;
  goals: GoalProgress[];
  /** Every goal met: the owner can unlock it. */
  ready: boolean;
}

/** The next level after `level` and how close the owner is, or null at the top. */
export function nextLevel(level: number, stats: ProgressStats): NextLevel | null {
  const next = LEVELS.find((l) => l.number === level + 1);
  if (!next) return null;
  const goals = next.goals.map((g) => ({ label: g.label, current: Math.min(stats[g.stat], g.target), target: g.target, done: stats[g.stat] >= g.target }));
  return { level: next, goals, ready: goals.every((g) => g.done) };
}

export function levelInfo(level: number): Level {
  return LEVELS.find((l) => l.number === level) ?? LEVELS[0];
}

/** Clamp a stored level into the defined range. */
export function clampLevel(n: number): number {
  return Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number.isFinite(n) ? n : 1)));
}
