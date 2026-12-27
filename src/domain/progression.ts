/**
 * The guided ramp (spec 0003): the app starts with a few actions and grows,
 * level by level, as the owner uses it, like a game unlocking new tools. A
 * level becomes unlockable when its goals (counted from the owner's own data)
 * are met, and unlocks when the owner presses Unlock, so even a data-rich
 * account learns one step at a time. Levels never go backwards, and "show
 * everything" skips the ramp. Gating is presentation only. The levels are worded
 * and ordered for an investor's work (spec 0007 section 5).
 */

export const FEATURES = [
  /** Follow-ups (promises) on logged touchpoints, and the open follow-ups list. */
  "followUps",
  /** Reminders on a person, and the reminders list. */
  "reminders",
  /** Roles (founder, investor, LP…) on people, role chips and the role filter. */
  "roles",
  /** Profile details beyond name, company and cadence: contact info, title, location, how we met, notes, tags. */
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
  /** Deal flow (spec 0007): the Deals, Companies and Intelligence (spec 0009) pages, the company form and a deal's controls. */
  "dealFlow",
  /** Portfolio support (spec 0008): the Portfolio page, what companies ask for and who might help. */
  "portfolio",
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
  /** People not archived with at least one logged conversation. */
  peopleContacted: number;
  /** Conversations logged (by hand or by the agent). */
  interactions: number;
  /** Distinct days with a logged conversation, in the owner's timezone (earlier dates count). */
  activeDays: number;
  /** Follow-ups plus reminders created. */
  promises: number;
  /** Follow-ups plus reminders completed. */
  promisesKept: number;
  /** People not archived with at least one role. */
  peopleWithRoles: number;
  /** People not archived with any detail beyond name, company and cadence (contact info, title, notes, tags…). */
  peopleWithDetails: number;
  /** People with an LP stage, a deal-source quality, or an intro logged, plus asks taken on. */
  fundSignals: number;
  /** Companies not archived that carry a deal. */
  deals: number;
}

export interface Goal {
  label: string;
  stat: keyof ProgressStats;
  target: number;
  /** Where to go to work on it. */
  href: string;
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

/**
 * Six small steps, one habit each (spec 0003), in the order an investor's work
 * needs them (spec 0007). No level adds more than four features; every goal
 * uses only tools already unlocked, and counts what the owner has really done,
 * so a week of normal use gets through the ramp.
 */
export const LEVELS: Level[] = [
  {
    number: 1,
    name: "Your network",
    tagline: "Add the founders, investors and operators you need to stay close to, and log it when you talk.",
    unlocks: [],
    whatsNew: [],
    goals: [],
  },
  {
    number: 2,
    name: "Keep your word",
    tagline: "Write down what you promised, and tick it off when it's done.",
    unlocks: ["followUps", "reminders"],
    whatsNew: [
      "When you log a conversation, add what you promised and by when, like \"send the deck Friday\".",
      "Set a reminder on anyone's page, like a board meeting or a fund close.",
      "Both wait on This week until you tick them off.",
    ],
    goals: [
      { label: "Add 3 people with a schedule", stat: "peopleWithCadence", target: 3, href: "/people/new" },
      { label: "Log a conversation with 3 of them (earlier dates are fine)", stat: "peopleContacted", target: 3, href: "/people" },
    ],
  },
  {
    number: 3,
    name: "Deal flow",
    tagline: "Track the companies you're looking at, from first call to decision.",
    unlocks: ["dealFlow", "roles", "customCadence", "archive"],
    whatsNew: [
      "Deals and Companies are in the menu. Add a company you're looking at and move it from New to a decision.",
      "The Deals page shows how long each company has sat at its stage, with notes you can copy for the Monday meeting.",
      "Intelligence shows your whole network at once: a graph of who is linked to what, and tables you can search and filter.",
      "Say who each person is (founder, investor, operator…) to get a suggested schedule, or set exact days. This week can filter by role.",
      "Archive anyone you've stopped tracking from their page.",
    ],
    goals: [
      { label: "Write down 2 promises or reminders", stat: "promises", target: 2, href: "/people" },
      { label: "Tick 1 off", stat: "promisesKept", target: 1, href: "/" },
      { label: "Conversations on 2 different days (earlier dates count)", stat: "activeDays", target: 2, href: "/people" },
    ],
  },
  {
    number: 4,
    name: "Know them",
    tagline: "Jot down the details that make the next conversation better.",
    unlocks: ["details", "richLogging", "peopleFilters", "import"],
    whatsNew: [
      "Title, email, phone, notes and labels now live on each person, beside their company.",
      "Any conversation can carry notes, and there are more ways to log one.",
      "People has search, filters and sort, so you can find a founder by company, label or something they said.",
      "Have your network in a spreadsheet? Import is now in the menu.",
    ],
    goals: [
      { label: "Add a company to your deal flow", stat: "deals", target: 1, href: "/companies/new" },
      { label: "Say who 3 people are to you", stat: "peopleWithRoles", target: 3, href: "/people" },
      { label: "Keep track of 8 people", stat: "people", target: 8, href: "/people/new" },
      { label: "Conversations on 3 different days", stat: "activeDays", target: 3, href: "/people" },
    ],
  },
  {
    number: 5,
    name: "Portfolio and LPs",
    tagline: "Help the companies you back, work the raise, and keep close to the people who send you deals.",
    unlocks: ["portfolio", "lpPipeline", "dealSources", "intros"],
    whatsNew: [
      "Portfolio is in the menu. Write down what each company needs (a hire, a customer, investors), see who in your network might help, and keep track of every intro you make.",
      "Prospective LPs get a stage and a commitment, and People has an LP board with committed and soft-circled totals.",
      "Rate the people who send you deals, and log their intros. An intro to someone at a startup records who sent you the deal.",
    ],
    goals: [
      { label: "Add details for 3 people", stat: "peopleWithDetails", target: 3, href: "/people" },
      { label: "Log 10 conversations", stat: "interactions", target: 10, href: "/people" },
      { label: "Conversations on 4 different days", stat: "activeDays", target: 4, href: "/people" },
    ],
  },
  {
    number: 6,
    name: "Your assistant",
    tagline: "You've logged plenty by hand. Time for help: an assistant you text.",
    unlocks: ["agent", "settings"],
    whatsNew: [
      "Connect your phone in Settings and text what happened, like \"coffee with Priya, send her the deck Friday\".",
      "It logs it, saves the promise, drafts messages you send yourself, and texts you a weekday morning brief of the people and deals that need you.",
      "Settings also has your timezone, default schedules by role, and export.",
    ],
    goals: [
      { label: "Set an LP stage, rate a deal source, log an intro or take on an ask", stat: "fundSignals", target: 1, href: "/people" },
      { label: "Log 15 conversations", stat: "interactions", target: 15, href: "/people" },
      { label: "Conversations on 5 different days", stat: "activeDays", target: 5, href: "/people" },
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
  href: string;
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
  const goals = next.goals.map((g) => ({ label: g.label, current: Math.min(stats[g.stat], g.target), target: g.target, done: stats[g.stat] >= g.target, href: g.href }));
  return { level: next, goals, ready: goals.every((g) => g.done) };
}

export function levelInfo(level: number): Level {
  return LEVELS.find((l) => l.number === level) ?? LEVELS[0];
}

/** Clamp a stored level into the defined range. */
export function clampLevel(n: number): number {
  return Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number.isFinite(n) ? n : 1)));
}
