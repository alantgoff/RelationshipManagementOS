import { describe, expect, it } from "vitest";
import { askSteps, portfolioReachOut, type Candidacy, type OpenAsk } from "@/domain/ask-steps";
import { nextSteps, type ContactSnapshot, type NextStep } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";

/** Spec 0008 section 3 (PS-2): each row of the table, at its boundary days, on the person who carries it. */

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const all = featuresAt(MAX_LEVEL);
const CO = { companyId: "co1", company: "Okapi" };
const ABOUT = { kind: "ask", askId: "a1", ...CO };

function contact(over: Partial<ContactSnapshot> = {}): ContactSnapshot {
  return {
    id: "p1",
    name: "Raj",
    health: "fresh",
    cadenceDays: 45,
    lastContactAt: daysAgo(20),
    lastNonIntroContactAt: null,
    roles: ["founder"],
    lpStage: null,
    dealSourceQuality: null,
    openFollowUps: [],
    openReminders: [],
    pendingDrafts: 0,
    introducedBy: null,
    introsGiven: [],
    ...over,
  };
}
const ask = (over: Partial<OpenAsk> = {}): OpenAsk => ({ askId: "a1", ...CO, title: "VP Sales", openedAt: daysAgo(5), live: 0, declined: 0, introduced: [], ...over });
const cand = (over: Partial<Candidacy> = {}): Candidacy => ({ askId: "a1", candidateId: "k1", ...CO, title: "VP Sales", state: "idea", stateSince: daysAgo(3), ...over });
const lead = (a: Partial<OpenAsk>, over: Partial<ContactSnapshot> = {}) => askSteps(contact({ asks: [ask(a)], ...over }), NOW, "UTC", all);
const helper = (k: Partial<Candidacy>, over: Partial<ContactSnapshot> = {}) => askSteps(contact({ name: "Ines", roles: ["operator"], candidacies: [cand(k)], ...over }), NOW, "UTC", all);

describe("an open ask nobody has been suggested for, on the company's lead contact", () => {
  const find = (why: string, urgency: NextStep["urgency"], score: number) => [{ ...ABOUT, title: "Find someone for Okapi: VP Sales", why, urgency, score, findSomeone: true }];

  it("waits three days, is soon until the fourteenth, then now", () => {
    expect(lead({ openedAt: daysAgo(2) })).toEqual([]);
    expect(lead({ openedAt: daysAgo(3) })).toEqual(find("You took this on 3 days ago; nobody suggested yet.", "soon", 57));
    expect(lead({ openedAt: daysAgo(13) })).toEqual(find("You took this on 13 days ago; nobody suggested yet.", "soon", 57));
    expect(lead({ openedAt: daysAgo(14) })).toEqual(find("You took this on 14 days ago and haven't suggested anyone.", "now", 67));
    expect(lead({ openedAt: daysAgo(60) })).toEqual(find("You took this on 60 days ago and haven't suggested anyone.", "now", 67));
  });

  it("says so when everyone suggested was no fit, rather than that nobody was", () => {
    expect(lead({ openedAt: daysAgo(5), declined: 1 })).toEqual(find("You took this on 5 days ago; nobody suggested so far was a fit.", "soon", 57));
    expect(lead({ openedAt: daysAgo(20), declined: 2 })).toEqual(find("You took this on 20 days ago; nobody suggested so far was a fit.", "now", 67));
    expect(lead({ openedAt: daysAgo(20), declined: 2, live: 1 })).toEqual([]);
  });

  it("is quiet once anyone still in play has been suggested", () => {
    expect(lead({ openedAt: daysAgo(20), live: 1 })).toEqual([]);
  });

  it("counts calendar days in the owner's timezone", () => {
    // Taken on at 23:30 in New York on the 21st, which is the 22nd in UTC. At 11:00 New York on the 24th that is 3 days.
    const opened = new Date("2026-09-22T03:30:00Z");
    const a = contact({ asks: [ask({ openedAt: opened })] });
    expect(askSteps(a, NOW, "America/New_York", all)).toHaveLength(1);
    expect(askSteps(a, NOW, "UTC", all)).toEqual([]);
  });
});

describe("an intro that was made, on the company's lead contact", () => {
  const howItWent = (who: string, ago: string) => [{ ...ABOUT, title: `Ask Raj how it went with ${who}`, why: `You introduced them ${ago}.`, urgency: "soon", score: 62 }];

  it("asks the founder how it went 14 days on, and not before", () => {
    const made = (n: number) => ({ live: 1, introduced: [{ name: "Ines", at: daysAgo(n) }] });
    expect(lead(made(13), { lastContactAt: daysAgo(40) })).toEqual([]);
    expect(lead(made(14), { lastContactAt: daysAgo(40) })).toEqual(howItWent("Ines", "14 days ago"));
    expect(lead(made(30), { lastContactAt: daysAgo(40) })).toEqual(howItWent("Ines", "30 days ago"));
  });

  it("not once a conversation with the founder is logged on a later day: they have said how it went", () => {
    const made = { live: 1, introduced: [{ name: "Ines", at: daysAgo(20) }] };
    // The day of the intro is the intro itself.
    expect(lead(made, { lastContactAt: daysAgo(20) })).toHaveLength(1);
    expect(lead(made, { lastContactAt: daysAgo(19) })).toEqual([]);
    expect(lead(made, { lastContactAt: null })).toHaveLength(1);
  });

  it("asks about the intro that has waited longest", () => {
    const two = { live: 2, introduced: [{ name: "Ines", at: daysAgo(15) }, { name: "Kenji", at: daysAgo(25) }] };
    expect(lead(two, { lastContactAt: daysAgo(40) })).toEqual(howItWent("Kenji", "25 days ago"));
  });
});

describe("someone who might help, on that person", () => {
  it("an idea is put to them after two days, with the move to Asked one tap away", () => {
    expect(helper({ state: "idea", stateSince: daysAgo(1) })).toEqual([]);
    expect(helper({ state: "idea", stateSince: daysAgo(2) })).toEqual([
      { ...ABOUT, title: "Ask Ines if they're open to meeting Okapi", why: "For Okapi: VP Sales.", urgency: "soon", score: 61, candidate: { id: "k1", from: "idea", to: "asked" } },
    ]);
  });

  it("someone asked is chased after five days with nothing logged since", () => {
    const hear = [{ ...ABOUT, title: "Hear back from Ines about Okapi", why: "You asked 5 days ago.", urgency: "soon", score: 61 }];
    expect(helper({ state: "asked", stateSince: daysAgo(4) }, { lastContactAt: daysAgo(30) })).toEqual([]);
    expect(helper({ state: "asked", stateSince: daysAgo(5) }, { lastContactAt: daysAgo(30) })).toEqual(hear);
    // The message that asked them, logged the same day, is not their answer.
    expect(helper({ state: "asked", stateSince: daysAgo(5) }, { lastContactAt: daysAgo(5) })).toEqual(hear);
  });

  it("once they have been spoken to on a later day, the intro is what is left, one tap away", () => {
    const intro = (ago: string) => [
      { ...ABOUT, title: "Introduce Ines to Okapi", why: `You asked ${ago} and have spoken since. If they're open to it, make the intro.`, urgency: "soon", score: 63, candidate: { id: "k1", from: "asked", to: "introduced" } },
    ];
    expect(helper({ state: "asked", stateSince: daysAgo(5) }, { lastContactAt: daysAgo(4) })).toEqual(intro("5 days ago"));
    expect(helper({ state: "asked", stateSince: daysAgo(1) }, { lastContactAt: daysAgo(0) })).toEqual(intro("yesterday"));
    expect(helper({ state: "asked", stateSince: daysAgo(1) }, { lastContactAt: daysAgo(1) })).toEqual([]);
  });

  it("introduced, helped and no fit ask nothing of them", () => {
    for (const state of ["introduced", "helped", "no_fit"] as const) expect(helper({ state, stateSince: daysAgo(40) })).toEqual([]);
  });
});

describe("one step per person, and when there is none", () => {
  it("the highest score wins, then whatever has waited longest", () => {
    const both = contact({
      asks: [ask({ openedAt: daysAgo(20) }), ask({ askId: "a2", title: "A design partner", openedAt: daysAgo(30) })],
      candidacies: [cand({ askId: "a3", company: "Larkspur", companyId: "co2", stateSince: daysAgo(9) })],
    });
    const [step, ...rest] = askSteps(both, NOW, "UTC", all);
    expect(rest).toEqual([]);
    expect(step).toMatchObject({ title: "Find someone for Okapi: A design partner", askId: "a2", score: 67 });

    const ideas = contact({ candidacies: [cand({ candidateId: "k1", stateSince: daysAgo(3) }), cand({ candidateId: "k2", askId: "a2", title: "CFO", stateSince: daysAgo(8) })] });
    expect(askSteps(ideas, NOW, "UTC", all)[0]).toMatchObject({ askId: "a2", why: "For Okapi: CFO." });
  });

  it("the owner's own plan silences them", () => {
    const planned = { openReminders: [{ id: "r1", reason: "Board meeting", dueAt: new Date(NOW.getTime() + 5 * 86_400_000) }] };
    expect(lead({ openedAt: daysAgo(20) }, planned)).toEqual([]);
    expect(helper({ stateSince: daysAgo(9) }, planned)).toEqual([]);
  });

  it("nothing without the portfolio tools", () => {
    const c = contact({ asks: [ask({ openedAt: daysAgo(20) })], candidacies: [cand({ stateSince: daysAgo(9) })] });
    expect(askSteps(c, NOW, "UTC", featuresAt(4))).toEqual([]);
    expect(askSteps(c, NOW, "UTC", featuresAt(5))).toHaveLength(1);
  });
});

describe("in the whole model", () => {
  it("an ask's step takes the place of a generic reach-out and is at least as urgent", () => {
    const cold = contact({ name: "Ines", roles: [], health: "cold", cadenceDays: 30, lastContactAt: daysAgo(70), candidacies: [cand({ stateSince: daysAgo(9) })] });
    const steps = nextSteps(cold, NOW, all, "UTC");
    expect(steps[0]).toMatchObject({ kind: "ask", title: "Ask Ines if they're open to meeting Okapi", urgency: "now" });
    expect(steps.some((s) => s.kind === "reach_out")).toBe(false);
  });

  it("a portfolio founder's reach-out is worded for the job", () => {
    const due = contact({ health: "cold", lastContactAt: daysAgo(70), portfolioCompany: "Okapi" });
    expect(nextSteps(due, NOW, all, "UTC")[0]).toMatchObject({ kind: "reach_out", title: "Ask what Okapi needs this month" });
    const never = contact({ health: "never", lastContactAt: null, portfolioCompany: "Okapi" });
    expect(nextSteps(never, NOW, all, "UTC")[0]).toMatchObject({ kind: "first_contact", title: "Ask what Okapi needs first" });
    // Only a founder there, and only with the portfolio tools.
    expect(portfolioReachOut(contact({ roles: ["operator"], portfolioCompany: "Okapi" }), all)).toBeNull();
    expect(portfolioReachOut(due, featuresAt(4))).toBeNull();
    expect(nextSteps(due, NOW, featuresAt(4), "UTC")[0].title).not.toContain("Okapi");
  });
});
