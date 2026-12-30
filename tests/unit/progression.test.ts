import { describe, expect, it } from "vitest";
import { ROLE_LABELS, ROLE_ORDER, ROLES } from "@/domain/enums";
import { DEFAULT_CADENCE_DAYS } from "@/domain/health";
import { clampLevel, FEATURES, featuresAt, LEVELS, MAX_LEVEL, nextLevel, type ProgressStats } from "@/domain/progression";

const none: ProgressStats = {
  people: 0,
  peopleWithCadence: 0,
  peopleContacted: 0,
  interactions: 0,
  activeDays: 0,
  promises: 0,
  promisesKept: 0,
  peopleWithRoles: 0,
  peopleWithDetails: 0,
  fundSignals: 0,
  deals: 0,
};
const lots: ProgressStats = Object.fromEntries(Object.keys(none).map((k) => [k, 99])) as unknown as ProgressStats;

describe("guided ramp levels", () => {
  it("are the six of spec 0007 section 5, with portfolio support at level 5 and import a level earlier (spec 0008 section 5)", () => {
    expect(LEVELS.map((l) => [l.number, l.name, l.tagline, l.unlocks])).toEqual([
      [1, "Your network", "Add the founders, investors and operators you need to stay close to, and log it when you talk.", []],
      [2, "Keep your word", "Write down what you promised, and tick it off when it's done.", ["followUps", "reminders"]],
      [3, "Deal flow", "Track the companies you're looking at, from first call to decision.", ["dealFlow", "roles", "customCadence", "archive"]],
      [4, "Know them", "Jot down the details that make the next conversation better.", ["details", "richLogging", "peopleFilters", "import"]],
      [5, "Portfolio and LPs", "Help the companies you back, work the raise, and keep close to the people who send you deals.", ["portfolio", "lpPipeline", "dealSources", "intros"]],
      [6, "Your assistant", "You've logged plenty by hand. Time for help: an assistant you can talk to.", ["agent", "settings"]],
    ]);
  });

  it("never add more than four features at a level", () => {
    for (const l of LEVELS) expect(l.unlocks.length, l.name).toBeLessThanOrEqual(4);
    expect(featuresAt(4).portfolio).toBe(false);
    expect(featuresAt(5).portfolio).toBe(true);
    expect(featuresAt(4).import).toBe(true);
    expect(featuresAt(3).import).toBe(false);
  });

  it("keep their goals, and level 4 also asks for a company in the deal flow, which level 3's tools can add", () => {
    expect(LEVELS.map((l) => l.goals.map((g) => [g.stat, g.target]))).toEqual([
      [],
      [["peopleWithCadence", 3], ["peopleContacted", 3]],
      [["promises", 2], ["promisesKept", 1], ["activeDays", 2]],
      [["deals", 1], ["peopleWithRoles", 3], ["people", 8], ["activeDays", 3]],
      [["peopleWithDetails", 3], ["interactions", 10], ["activeDays", 4]],
      [["fundSignals", 1], ["interactions", 15], ["activeDays", 5]],
    ]);
    expect(LEVELS[3].goals[0]).toEqual({ label: "Add a company to your deal flow", stat: "deals", target: 1, href: "/companies/new" });
    expect(featuresAt(3).dealFlow).toBe(true);

    const three = { ...none, peopleWithRoles: 3, people: 8, activeDays: 3 };
    expect(nextLevel(3, three)!.ready).toBe(false);
    expect(nextLevel(3, { ...three, deals: 1 })!.ready).toBe(true);
  });

  it("speak an investor's work: no level's words mention friends or family, and none uses an em dash", () => {
    const words = LEVELS.flatMap((l) => [l.name, l.tagline, ...l.whatsNew, ...l.goals.map((g) => g.label)]);
    for (const line of words) {
      expect(line).not.toMatch(/friend|family/i);
      expect(line).not.toContain("\u2014");
    }
  });

  it("never add more than four features at once, and every goal links somewhere", () => {
    for (const l of LEVELS) expect(l.unlocks.length).toBeLessThanOrEqual(4);
    for (const g of LEVELS.flatMap((l) => l.goals)) expect(g.href).toMatch(/^\//);
  });

  it("are numbered 1..n, each level after the first has goals, and every feature unlocks exactly once", () => {
    expect(LEVELS.map((l) => l.number)).toEqual(Array.from({ length: MAX_LEVEL }, (_, i) => i + 1));
    expect(LEVELS[0].goals).toEqual([]);
    for (const l of LEVELS.slice(1)) {
      expect(l.goals.length).toBeGreaterThan(0);
      expect(l.whatsNew.length).toBeGreaterThan(0);
      expect(l.unlocks.length).toBeGreaterThan(0);
    }
    const unlocked = LEVELS.flatMap((l) => l.unlocks);
    expect([...unlocked].sort()).toEqual([...FEATURES].sort());
  });

  it("start with nothing extra, add features level by level, and show everything on request", () => {
    expect(Object.values(featuresAt(1)).every((on) => !on)).toBe(true);
    let previous = featuresAt(1);
    for (let level = 2; level <= MAX_LEVEL; level++) {
      const now = featuresAt(level);
      for (const f of FEATURES) if (previous[f]) expect(now[f]).toBe(true); // never taken away
      for (const f of LEVELS[level - 1].unlocks) expect([previous[f], now[f]]).toEqual([false, true]);
      previous = now;
    }
    expect(Object.values(featuresAt(MAX_LEVEL)).every(Boolean)).toBe(true);
    expect(Object.values(featuresAt(1, true)).every(Boolean)).toBe(true);
  });

  it("report progress toward the next level, capped at each target, and ready only when every goal is met", () => {
    const start = nextLevel(1, none)!;
    expect(start.level.number).toBe(2);
    expect(start.ready).toBe(false);
    expect(start.goals.every((g) => g.current === 0 && !g.done)).toBe(true);

    const half = nextLevel(1, { ...none, peopleWithCadence: 5, peopleContacted: 1 })!;
    expect(half.goals.map((g) => [g.current, g.target, g.done])).toEqual([
      [3, 3, true],
      [1, 3, false],
    ]);
    expect(half.ready).toBe(false);
    expect(nextLevel(1, lots)!.ready).toBe(true);
  });

  it("stop at the top level and clamp stored values into range", () => {
    expect(nextLevel(MAX_LEVEL, lots)).toBeNull();
    expect([clampLevel(0), clampLevel(2.7), clampLevel(99), clampLevel(Number.NaN)]).toEqual([1, 2, MAX_LEVEL, 1]);
  });
});

describe("roles in every list (spec 0007 section 5)", () => {
  it("are ordered for the job, every role once, with friend and family after the work roles", () => {
    expect([...ROLE_ORDER].sort()).toEqual([...ROLES].sort());
    expect(ROLE_ORDER.map((r) => ROLE_LABELS[r])).toEqual([
      "Founder",
      "Investor",
      "Deal source",
      "Prospective LP",
      "Committed LP",
      "Operator",
      "Corporate",
      "Advisor",
      "Service provider",
      "Friend",
      "Family",
      "Other",
    ]);
  });

  it("give operators and corporates a 90-day default schedule", () => {
    expect(DEFAULT_CADENCE_DAYS).toMatchObject({ operator: 90, corporate: 90 });
  });
});
