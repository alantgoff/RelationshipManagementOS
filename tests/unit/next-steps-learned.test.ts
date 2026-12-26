import { describe, expect, it } from "vitest";
import type { DealStage } from "@/domain/enums";
import type { Learned } from "@/domain/history";
import { fitCadence, hasPlan } from "@/domain/learned-steps";
import { isSlipping, nextSteps, type ContactSnapshot } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const all = featuresAt(MAX_LEVEL);
const level1 = featuresAt(1);
const NY = "America/New_York";

function contact(over: Partial<ContactSnapshot> = {}): ContactSnapshot {
  return {
    id: "p1",
    name: "Priya",
    health: "warm",
    cadenceDays: 21,
    lastContactAt: daysAgo(15),
    lastNonIntroContactAt: null,
    roles: [],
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

/** A rhythm of `days`, with enough gaps since the last edit to be trusted over a schedule. */
const rhythm = (days: number, over: Partial<Learned> = {}): Learned => ({ contactDays: 7, rhythm: { days, gaps: 6 }, gapsSinceEdit: 4, deepSinceStage: null, ...over });

const steps = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => nextSteps(c, now, f, tz);
const top = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => steps(c, f, tz, now)[0];
const kinds = (c: ContactSnapshot, f = all) => steps(c, f).map((s) => s.kind);

const SIX_WEEKS = "You two usually talk about every 6 weeks.";
const THREE_WEEKS = "You two usually talk about every 3 weeks.";
const SET_CADENCE = { kind: "set_cadence", title: "Decide how often to keep in touch", why: "Pick how often, and they'll come up on This week when it's time.", urgency: "later", score: 5 };

/** A monthly schedule (C 30) between two people who really talk every 6 weeks (R 45). */
const monthly = (since: number, over: Partial<ContactSnapshot> = {}) =>
  contact({ cadenceDays: 30, health: since <= 45 ? "due" : "cold", lastContactAt: daysAgo(since), learned: rhythm(45), ...over });
/** A quarterly schedule (C 90) between two people who really talk every 3 weeks (R 21): slipping from day 42 to day 63. */
const quarterly = (since: number, over: Partial<ContactSnapshot> = {}) =>
  contact({ cadenceDays: 90, health: since <= 45 ? "fresh" : "warm", lastContactAt: daysAgo(since), learned: rhythm(21), ...over });
/** No schedule, and a rhythm of `days` learned from one gap since the record was last edited. */
const unscheduled = (since: number, days = 21, over: Partial<ContactSnapshot> = {}) =>
  contact({ cadenceDays: null, health: "no_cadence", lastContactAt: daysAgo(since), learned: rhythm(days, { gapsSinceEdit: 1 }), ...over });

describe("learned signals in the decision model (spec 0005 §2)", () => {
  describe("stretched schedule", () => {
    const plain = { kind: "reach_out", title: "Reach out", why: "It's been 50 days; you aim for every month.", urgency: "now", score: 57, generic: true };

    it("LS-2: a schedule tighter than the rhythm is paced by the rhythm, and the reason quotes both", () => {
      expect(steps(monthly(35), level1)).toStrictEqual([
        { kind: "reach_out", title: "Reach out", why: "It's been 35 days. You aim for every month, but you two usually talk about every 6 weeks.", urgency: "later", score: 36, generic: true, learned: true, learnedNote: SIX_WEEKS },
      ]);
      expect(top(monthly(50), level1)).toMatchObject({ kind: "reach_out", urgency: "soon", score: 40, why: "It's been 50 days. You aim for every month, but you two usually talk about every 6 weeks." });
      expect(top(monthly(80), level1)).toMatchObject({ kind: "reach_out", urgency: "now", score: 58, why: "It's been about 3 months. You aim for every month, but you two usually talk about every 6 weeks.", learnedNote: SIX_WEEKS });
    });

    it("steps up after R and after 1.5R, and the overdue bonus tops out at 20", () => {
      const at = (since: number) => [top(monthly(since), level1).score, top(monthly(since), level1).urgency];
      expect(at(45)).toEqual([36, "later"]);
      expect(at(46)).toEqual([40, "soon"]);
      expect(at(67)).toEqual([40, "soon"]);
      expect(at(68)).toEqual([55, "now"]);
      expect(at(180)).toEqual([70, "now"]);
    });

    it("keeps the reach-out's title rules and deal-source adjustment", () => {
      const source = (dealSourceQuality: "high" | "low") => top(monthly(35, { roles: ["deal_source"], dealSourceQuality }));
      expect(source("high")).toMatchObject({ kind: "reach_out", title: "Ask what they're seeing", generic: false, score: 41 });
      expect(source("low")).toMatchObject({ kind: "reach_out", title: "Light check-in: ask what they're seeing", generic: false, score: 26 });
      expect(top(monthly(35, { roles: ["friend"] }), featuresAt(3))).toMatchObject({ title: "Make plans to catch up", generic: false, score: 36 });
    });

    it("a promise still stands in for a generic stretched reach-out", () => {
      const s = steps(monthly(50, { openFollowUps: [{ id: "f", description: "send the memo", dueAt: null }] }), level1);
      expect(s).toEqual([expect.objectContaining({ kind: "open_promise", title: "Send the memo", score: 41, urgency: "soon" })]);
    });

    it("off without `learned`: the schedule's own reach-out, exactly", () => {
      expect(steps(monthly(50, { learned: undefined }), level1)).toStrictEqual([plain]);
      expect(steps(monthly(50, { learned: null }), level1)).toStrictEqual([plain]);
      expect(steps(monthly(50, { learned: rhythm(45, { rhythm: null }) }), level1)).toStrictEqual([plain]);
    });

    it("off when the rhythm is not live: the gap is over 4R", () => {
      expect(top(monthly(180), level1).learned).toBe(true);
      expect(steps(monthly(181), level1)).toStrictEqual([{ ...plain, why: "It's been about 6 months; you aim for every month.", score: 70 }]);
    });

    it("off when not trusted: one gap since the record was edited isn't enough to second-guess a schedule", () => {
      // Six gaps are read: against a set schedule, most of them (four) must have closed since the edit.
      expect(steps(monthly(50, { learned: rhythm(45, { gapsSinceEdit: 1 }) }), level1)).toStrictEqual([plain]);
      expect(steps(monthly(50, { learned: rhythm(45, { gapsSinceEdit: 3 }) }), level1)).toStrictEqual([plain]);
      expect(top(monthly(50, { learned: rhythm(45, { gapsSinceEdit: 4 }) }), level1).learned).toBe(true);
      // A rhythm read from two gaps needs both.
      const two = (gapsSinceEdit: number): Learned => ({ contactDays: 5, rhythm: { days: 45, gaps: 2 }, gapsSinceEdit, deepSinceStage: null });
      expect(steps(monthly(50, { learned: two(1) }), level1)).toStrictEqual([plain]);
      expect(top(monthly(50, { learned: two(2) }), level1).learned).toBe(true);
    });

    it("off when the rhythm is just under 1.5 times the schedule", () => {
      expect(steps(monthly(50, { learned: rhythm(44) }), level1)).toStrictEqual([plain]);
      expect(top(monthly(50, { learned: rhythm(45) }), level1).learned).toBe(true);
    });

    it("off when the schedule calls them fresh or warm", () => {
      expect(kinds(monthly(20, { health: "warm" }))).toEqual(["all_good"]);
    });

    it("off under a raise step or a pending intro", () => {
      expect(kinds(monthly(50, { roles: ["prospective_lp"], lpStage: "first_meeting" }))).toEqual(["advance_lp"]);
      expect(kinds(monthly(50, { introducedBy: { name: "Leo", at: daysAgo(5) } }))).toEqual(["meet_intro"]);
    });
  });

  describe("slipping", () => {
    it("a note jotted since they last talked is not a beat of the rhythm: they are still slipping, and the reason says since when", () => {
      // Last talked 50 days ago; a note ("heard she moved to Berlin") was logged yesterday, so health reads fresh.
      const noted = quarterly(1, { health: "fresh", learned: rhythm(21, { lastTalkAt: daysAgo(50) }) });
      expect(top(noted)).toMatchObject({ kind: "slipping", why: "It's been 50 days since you last talked; you two usually talk about every 3 weeks." });
      expect(isSlipping(top(noted))).toBe(true);
      // With the note left out of it, the same person reads the same way without the extra words.
      expect(top(quarterly(50, { learned: rhythm(21, { lastTalkAt: daysAgo(50) }) }))).toMatchObject({ kind: "slipping", why: "It's been 50 days; you two usually talk about every 3 weeks." });
    });

    it("a note does not bring a rhythm that has gone quiet back to life", () => {
      // No conversation for a year (past four beats of the rhythm), then a note yesterday: nothing is suggested from the old rhythm.
      const revived = unscheduled(1, 21, { learned: rhythm(21, { gapsSinceEdit: 1, lastTalkAt: daysAgo(365) }) });
      expect(steps(revived)).toStrictEqual([SET_CADENCE]);
    });

    it("LS-3: starts at exactly max(2R, R + 14), stops after 3R, and comes up for someone with no schedule", () => {
      expect(kinds(unscheduled(41))).toEqual(["set_cadence"]);
      expect(top(unscheduled(42), level1)).toStrictEqual({
        kind: "slipping",
        title: "Reach out",
        why: "It's been 42 days; you two usually talk about every 3 weeks.",
        urgency: "soon",
        score: 46,
        generic: true,
        learned: true,
        learnedNote: THREE_WEEKS,
      });
      expect(kinds(unscheduled(42))).toEqual(["slipping", "set_cadence"]);
      expect(top(unscheduled(63))).toMatchObject({ kind: "slipping", urgency: "soon", score: 50, why: "It's been about 2 months; you two usually talk about every 3 weeks." });
      expect(kinds(unscheduled(64))).toEqual(["set_cadence"]);
    });

    it("a short rhythm waits R + 14 days, not just 2R", () => {
      // R 10: max(20, 24) = 24, to 3R = 30.
      expect(kinds(unscheduled(23, 10))).toEqual(["set_cadence"]);
      expect(top(unscheduled(24, 10))).toMatchObject({ kind: "slipping", score: 48, why: "It's been 24 days; you two usually talk about every 2 weeks." });
      expect(top(unscheduled(30, 10))).toMatchObject({ kind: "slipping", score: 50 });
      expect(kinds(unscheduled(31, 10))).toEqual(["set_cadence"]);
    });

    it("off for a rhythm under 10 days", () => {
      // R 9 would otherwise slip from day max(18, 23) = 23 to day 27.
      for (const since of [23, 25, 27]) expect(kinds(unscheduled(since, 9))).toEqual(["set_cadence"]);
    });

    it("replaces 'nothing needed' and the calendar-due reach-out", () => {
      expect(kinds(quarterly(41))).toEqual(["all_good"]);
      expect(steps(quarterly(45))).toStrictEqual([
        { kind: "slipping", title: "Reach out", why: "It's been 45 days; you two usually talk about every 3 weeks.", urgency: "soon", score: 47, generic: true, learned: true, learnedNote: THREE_WEEKS },
      ]);
      expect(kinds(quarterly(63))).toEqual(["slipping"]);
      expect(kinds(quarterly(64))).toEqual(["all_good"]);
      // Warm by 24-hour periods but due today by the calendar.
      const dueToday = contact({ cadenceDays: 60, health: "warm", lastContactAt: daysAgo(60), learned: rhythm(21) });
      expect(top({ ...dueToday, learned: null })).toMatchObject({ kind: "reach_out", why: "You aim for every 60 days, and that's today." });
      expect(steps(dueToday)).toEqual([expect.objectContaining({ kind: "slipping", score: 49, why: "It's been about 2 months; you two usually talk about every 3 weeks." })]);
    });

    it("off when not trusted: two gaps since the edit with a schedule, one without", () => {
      expect(kinds(quarterly(45, { learned: rhythm(21, { gapsSinceEdit: 1 }) }))).toEqual(["all_good"]);
      expect(steps(unscheduled(45, 21, { learned: rhythm(21, { gapsSinceEdit: 0 }) }))).toStrictEqual([SET_CADENCE]);
      expect(kinds(unscheduled(45, 21, { learned: rhythm(21, { gapsSinceEdit: 1 }) }))).toEqual(["slipping", "set_cadence"]);
    });

    it("off when the schedule already calls them due or cold", () => {
      // C 30, R 14: day 40 is inside 2R..3R, but the schedule's own reach-out says it.
      const due = contact({ cadenceDays: 30, health: "due", lastContactAt: daysAgo(40), learned: rhythm(14) });
      expect(steps(due, level1)).toStrictEqual([{ kind: "reach_out", title: "Reach out", why: "It's been 40 days; you aim for every month.", urgency: "soon", score: 40, generic: true }]);
    });

    it("off with a plan: a future reminder", () => {
      expect(kinds(quarterly(45, { openReminders: [{ id: "r", reason: "Call about the board seat", dueAt: daysAgo(-10) }] }))).toEqual(["all_good"]);
    });

    it("still slipping when the only reminder is months away", () => {
      expect(kinds(quarterly(45, { openReminders: [{ id: "r", reason: "Birthday", dueAt: daysAgo(-200) }] }))).toContain("slipping");
    });

    it("off with a plan: a reminder snoozed to a later day (the snapshot carries its effective date)", () => {
      const overdue = { id: "r", reason: "Call about the board seat", dueAt: daysAgo(5) };
      expect(kinds(quarterly(45, { openReminders: [overdue] }))).toEqual(["reminder", "slipping"]);
      expect(kinds(quarterly(45, { openReminders: [{ ...overdue, dueAt: daysAgo(-4) }] }))).toEqual(["all_good"]);
    });

    it("off with a plan: a promise due today or later", () => {
      const promise = (dueAt: Date) => quarterly(45, { openFollowUps: [{ id: "f", description: "Send the memo", dueAt }] });
      expect(kinds(promise(daysAgo(0)))).toEqual(["keep_promise"]);
      expect(kinds(promise(daysAgo(-20)))).toEqual(["all_good"]);
    });

    it("a past-due reminder is not a plan", () => {
      const s = steps(quarterly(45, { openReminders: [{ id: "r", reason: "Call about the board seat", dueAt: daysAgo(1) }] }));
      expect(s.map((x) => [x.kind, x.score])).toEqual([["reminder", 96], ["slipping", 47]]);
    });

    it("off under a raise step: the raise speaks for an LP in an active stage", () => {
      const lp = quarterly(45, { roles: ["prospective_lp"], lpStage: "first_meeting" });
      expect(kinds(lp)).toEqual(["advance_lp"]);
      // Before the LP tools unlock there is no raise step, so the rhythm speaks.
      expect(steps(lp, featuresAt(4))).toEqual([expect.objectContaining({ kind: "slipping", title: "Share a fund update" })]);
    });

    it("off under a pending intro", () => {
      expect(kinds(quarterly(45, { introducedBy: { name: "Leo", at: daysAgo(5) } }))).toEqual(["meet_intro"]);
    });

    it("off while a deal step is proposed: the rhythm rules stand aside for the deal (spec 0007)", () => {
      const co = { companyId: "co1", company: "Halcyon" };
      const deal = (stage: DealStage, at: number) => ({ deal: { ...co, stage, stageSince: daysAgo(at), revisitOn: null, sourceName: null, lastContactAt: null, lastMeetingAt: null } });
      expect(kinds(quarterly(45, deal("diligence", 10)))).toEqual(["deal"]);
      expect(isSlipping(top(quarterly(45, deal("diligence", 10))))).toBe(false);
      // Even a low-key deal step speaks for them; the schedule's "nothing needed" is all that sits beside it.
      expect(kinds(quarterly(45, deal("met", 2)))).toEqual(["deal", "all_good"]);
      expect(steps(unscheduled(42, 21, deal("diligence", 10))).map((s) => s.title)).toEqual(["Move Halcyon's diligence forward", SET_CADENCE.title]);
      // A stretched schedule goes back to its own reach-out, which the deal step then stands in for.
      expect(steps(monthly(50, deal("diligence", 10)), featuresAt(3))).toEqual([expect.objectContaining({ kind: "deal", urgency: "now", score: 70 })]);
      // A deal that proposes nothing leaves the rhythm rules as they were.
      expect(steps(quarterly(45, deal("won", 10)))).toStrictEqual(steps(quarterly(45)));
      expect(steps(quarterly(45, deal("diligence", 10)), level1)).toStrictEqual(steps(quarterly(45), level1));
    });

    it("word back to whoever sent a deal stands in for a generic slipping step and carries its mark, as a thank-you does", () => {
      const sourced = [{ companyId: "co1", company: "Halcyon", stage: "met" as const, stageSince: daysAgo(3) }];
      expect(steps(quarterly(45, { name: "Paul", sourced }))).toEqual([expect.objectContaining({ kind: "source_loop", score: 62, urgency: "soon", slipping: true, learnedNote: THREE_WEEKS })]);
      expect(kinds(quarterly(45, { name: "Paul", roles: ["friend"], sourced }))).toEqual(["source_loop", "slipping"]);
    });

    it("a dated promise stands in for a generic slipping step, as it does for 'Reach out'", () => {
      const overdue = { openFollowUps: [{ id: "f", description: "send the memo", dueAt: daysAgo(2) }] };
      expect(steps(quarterly(45, overdue), level1)).toEqual([expect.objectContaining({ kind: "keep_promise", title: "Send the memo", urgency: "now", score: 102 })]);
      // A tailored one says something of its own, so it stays.
      expect(kinds(quarterly(45, { ...overdue, roles: ["friend"] }), featuresAt(3))).toEqual(["keep_promise", "slipping"]);
    });

    it("lifts whatever stands in above the slipping score and to its urgency", () => {
      const undated = steps(quarterly(45, { openFollowUps: [{ id: "f", description: "Send the memo", dueAt: null }] }), level1);
      expect(undated).toEqual([expect.objectContaining({ kind: "open_promise", score: 48, urgency: "soon", followUpId: "f" })]);
      const thanks = { introsGiven: [{ toName: "Alex", at: daysAgo(50), metAt: daysAgo(46) }] };
      expect(kinds(quarterly(45, thanks), level1)).toEqual(["close_intro_loop"]);
      expect(kinds(quarterly(45, { ...thanks, roles: ["friend"] }), featuresAt(3))).toEqual(["close_intro_loop", "slipping"]);
    });

    it("marks whatever leads in its place, with the learned sentence, so This week still lists them", () => {
      // A promise too old to come up by itself stands in for the generic step: without the mark nothing says they are slipping.
      const stale = quarterly(45, { openFollowUps: [{ id: "f", description: "Send the memo", dueAt: null, madeAt: daysAgo(70) }] });
      expect(steps(stale, level1)).toEqual([expect.objectContaining({ kind: "open_promise", score: 48, urgency: "soon", slipping: true, learnedNote: THREE_WEEKS })]);
      expect(isSlipping(top(stale, level1))).toBe(true);
      // A thank-you outranks a tailored slipping step, which stays second.
      const thanks = quarterly(45, { roles: ["friend"], introsGiven: [{ toName: "Alex", at: daysAgo(50), metAt: daysAgo(46) }] });
      const [lead, second] = steps(thanks, featuresAt(3));
      expect(lead).toMatchObject({ kind: "close_intro_loop", score: 55, slipping: true, learnedNote: THREE_WEEKS });
      expect(second).toMatchObject({ kind: "slipping", title: "Make plans to catch up" });
      expect(second.slipping).toBeUndefined();
      // The slipping step itself needs no mark, and nobody else gets one.
      expect(top(quarterly(45)).slipping).toBeUndefined();
      expect(isSlipping(top(quarterly(45)))).toBe(true);
      expect(isSlipping(top(monthly(80), level1))).toBe(false);
      expect(isSlipping(top(quarterly(20)))).toBe(false);
    });

    it("is worded like a reach-out: tailored once roles unlock, plain 'Reach out' at level 1", () => {
      const friend = quarterly(45, { roles: ["friend"] });
      expect(top(friend, featuresAt(3))).toMatchObject({ kind: "slipping", title: "Make plans to catch up", generic: false });
      expect(top(friend, level1)).toMatchObject({ kind: "slipping", title: "Reach out", generic: true });
    });

    it("takes the deal-source adjustment", () => {
      const source = (dealSourceQuality: "high" | "low") => top(quarterly(45, { roles: ["deal_source"], dealSourceQuality }));
      expect(source("high")).toMatchObject({ kind: "slipping", title: "Ask what they're seeing", score: 52 });
      expect(source("low")).toMatchObject({ kind: "slipping", title: "Light check-in: ask what they're seeing", score: 37 });
    });
  });

  describe("suggested schedule", () => {
    // LS-4: five conversations 45 days apart, the last 64 days ago, no schedule.
    const sixWeekly = (over: Partial<ContactSnapshot> = {}) => unscheduled(64, 45, over);

    it("LS-4: names the schedule the log supports and offers it in one tap, without putting them on This week", () => {
      expect(steps(sixWeekly())).toStrictEqual([
        {
          kind: "set_cadence",
          title: "Keep in touch every 6 weeks",
          why: "No schedule set; you two usually talk about every 6 weeks.",
          urgency: "later",
          score: 5,
          suggestedCadence: { days: 45, label: "every 6 weeks" },
          learned: true,
          learnedNote: SIX_WEEKS,
        },
      ]);
    });

    it("picks from the four presets until custom schedules unlock", () => {
      expect(top(sixWeekly(), featuresAt(2))).toMatchObject({ title: "Keep in touch every 2 months", suggestedCadence: { days: 60, label: "every 2 months" } });
      expect(top(sixWeekly(), featuresAt(3))).toMatchObject({ title: "Keep in touch every 6 weeks", suggestedCadence: { days: 45, label: "every 6 weeks" } });
    });

    it("sits beside a slipping step", () => {
      expect(steps(unscheduled(42)).map((s) => s.title)).toEqual(["Reach out", "Keep in touch every 3 weeks"]);
    });

    it("off without history since the last edit: today's step, exactly", () => {
      expect(steps(sixWeekly({ learned: rhythm(45, { gapsSinceEdit: 0 }) }))).toStrictEqual([SET_CADENCE]);
      expect(steps(sixWeekly({ learned: undefined }))).toStrictEqual([SET_CADENCE]);
    });

    it("off when the rhythm is not live", () => {
      expect(top(unscheduled(180, 45)).title).toBe("Keep in touch every 6 weeks");
      expect(steps(unscheduled(181, 45))).toStrictEqual([SET_CADENCE]);
    });

    it("off when the ladder has no value that loose", () => {
      // 0.8 x 120 = 96: past the presets' 90, within the custom ladder.
      expect(steps(unscheduled(130, 120), featuresAt(2))).toStrictEqual([SET_CADENCE]);
      expect(top(unscheduled(130, 120))).toMatchObject({ title: "Keep in touch every 4 months", suggestedCadence: { days: 120, label: "every 4 months" } });
      // 0.8 x 226 is past the custom ladder's 180.
      expect(steps(unscheduled(250, 226))).toStrictEqual([SET_CADENCE]);
      expect(top(unscheduled(250, 225))).toMatchObject({ title: "Keep in touch every 6 months" });
    });

    it("off under a raise step or a pending intro", () => {
      expect(steps(sixWeekly({ roles: ["prospective_lp"], lpStage: "first_meeting" })).map((s) => s.title)).toEqual(["Send the deck and offer data room access", SET_CADENCE.title]);
      expect(steps(sixWeekly({ introducedBy: { name: "Leo", at: daysAgo(5) } })).map((s) => s.title)).toEqual(["Follow up on Leo's intro", SET_CADENCE.title]);
    });
  });

  describe("fit the schedule", () => {
    const fit = {
      kind: "fit_cadence",
      title: "Change the schedule to every 6 weeks",
      why: "That's closer to how often you two actually talk.",
      urgency: "later",
      score: 8,
      suggestedCadence: { days: 45, label: "every 6 weeks" },
      learned: true,
      learnedNote: SIX_WEEKS,
    };

    it("is offered beside the stretched reach-out once custom schedules unlock", () => {
      const s = steps(monthly(35), featuresAt(3));
      expect(s.map((x) => x.kind)).toEqual(["reach_out", "fit_cadence"]);
      expect(s[1]).toStrictEqual(fit);
    });

    it("off before custom schedules unlock", () => {
      expect(kinds(monthly(35), featuresAt(2))).toEqual(["reach_out"]);
    });

    it("off whenever the reach-out is not stretched: it is never offered alone", () => {
      expect(kinds(monthly(35, { learned: rhythm(45, { gapsSinceEdit: 1 }) }))).toEqual(["reach_out"]);
      expect(kinds(monthly(35, { learned: rhythm(44) }))).toEqual(["reach_out"]);
      expect(kinds(monthly(181))).toEqual(["reach_out"]);
      expect(kinds(monthly(20, { health: "warm" }))).toEqual(["all_good"]);
      expect(kinds(monthly(50, { roles: ["prospective_lp"], lpStage: "first_meeting" }))).toEqual(["advance_lp"]);
    });

    it("off when the suggestion would not loosen the schedule (S <= C)", () => {
      // A stretched schedule always has S > C (0.8R >= 1.2C), so the guard is checked on the rule itself.
      expect(fitCadence(30, 45)).toStrictEqual(fit);
      expect(fitCadence(45, 45)).toBeNull();
      expect(fitCadence(60, 50)).toBeNull();
    });

    it("off when the ladder has no value that loose", () => {
      const yearly = contact({ cadenceDays: 100, health: "due", lastContactAt: daysAgo(120), learned: rhythm(230) });
      expect(kinds(yearly)).toEqual(["reach_out"]);
      expect(top(yearly).learned).toBe(true);
      expect(fitCadence(100, 230)).toBeNull();
    });

    it("LS-4: is never the top step, whatever else is going on", () => {
      const extras: Partial<ContactSnapshot>[] = [
        {},
        { roles: ["deal_source"], dealSourceQuality: "low" },
        { openFollowUps: [{ id: "f", description: "Send the memo", dueAt: null }] },
        { openFollowUps: [{ id: "f", description: "Change the schedule to every 6 weeks", dueAt: null }] },
        { introsGiven: [{ toName: "Alex", at: daysAgo(30), metAt: daysAgo(20) }] },
      ];
      let seen = 0;
      for (const extra of extras) {
        for (let since = 31; since <= 180; since++) {
          const s = steps(monthly(since, extra));
          const at = s.findIndex((x) => x.kind === "fit_cadence");
          if (at >= 0) seen++;
          expect(at, `day ${since}`).not.toBe(0);
        }
      }
      expect(seen).toBeGreaterThan(500);
    });
  });

  describe("undated promises age", () => {
    const promised = (age: number | null) => contact({ openFollowUps: [{ id: "f", description: "send the memo", dueAt: null, madeAt: age == null ? null : daysAgo(age) }] });
    const today = { kind: "open_promise", title: "Send the memo", why: "You promised this, with no date set.", urgency: "later", score: 30, followUpId: "f" };

    it("LS-7: one made 10 days ago comes up (score 60); one made 3 days ago does not", () => {
      expect(steps(promised(10))).toStrictEqual([{ kind: "open_promise", title: "Send the memo", why: "You promised this 10 days ago, with no date set.", urgency: "soon", score: 60, followUpId: "f" }]);
      expect(steps(promised(3))[0]).toStrictEqual(today);
      expect(kinds(promised(3))).toEqual(["open_promise", "all_good"]);
    });

    it("ages from day 7 to day 60, and not without the date it was made", () => {
      expect(top(promised(6))).toStrictEqual(today);
      expect(top(promised(7))).toMatchObject({ score: 60, urgency: "soon", why: "You promised this 7 days ago, with no date set." });
      expect(top(promised(60))).toMatchObject({ score: 60, urgency: "soon", why: "You promised this 60 days ago, with no date set." });
      expect(top(promised(61))).toStrictEqual(today);
      expect(top(promised(null))).toStrictEqual(today);
      expect(top(contact({ openFollowUps: [{ id: "f", description: "send the memo", dueAt: null }] }))).toStrictEqual(today);
    });

    it("counts calendar days in the owner's timezone", () => {
      // Made at 23:30 on Sep 16 in New York (Sep 17 in UTC); it is now 09:00 on Sep 23 there.
      const late = contact({ health: "fresh", lastContactAt: new Date("2026-09-17T03:30:00Z"), openFollowUps: [{ id: "f", description: "Send the memo", dueAt: null, madeAt: new Date("2026-09-17T03:30:00Z") }] });
      const morning = new Date("2026-09-23T13:00:00Z");
      expect(top(late, all, NY, morning)).toMatchObject({ score: 60, why: "You promised this 7 days ago, with no date set." });
      expect(top(late, all, "UTC", morning)).toMatchObject({ score: 30, why: "You promised this, with no date set." });
    });

    it("a dated promise is unchanged by when it was made", () => {
      const dated = contact({ openFollowUps: [{ id: "f", description: "Send the memo", dueAt: daysAgo(-3), madeAt: daysAgo(20) }] });
      expect(top(dated)).toMatchObject({ kind: "promise_soon", score: 45, why: "You promised this; it's due in 3 days." });
    });
  });

  describe("hasPlan", () => {
    const reminder = (dueAt: Date) => contact({ openReminders: [{ id: "r", reason: "Call", dueAt }] });
    const promise = (dueAt: Date | null) => contact({ openFollowUps: [{ id: "f", description: "Send the memo", dueAt }] });

    it("a reminder dated today or later is a plan; a past-due one is not", () => {
      expect(hasPlan(reminder(daysAgo(-10)), NOW, "UTC")).toBe(true);
      expect(hasPlan(reminder(daysAgo(0)), NOW, "UTC")).toBe(true);
      expect(hasPlan(reminder(daysAgo(1)), NOW, "UTC")).toBe(false);
      // A date a month out is a plan; a birthday next summer is not.
      expect(hasPlan(reminder(daysAgo(-30)), NOW, "UTC")).toBe(true);
      expect(hasPlan(reminder(daysAgo(-31)), NOW, "UTC")).toBe(false);
      expect(hasPlan(reminder(daysAgo(-200)), NOW, "UTC")).toBe(false);
    });

    it("a promise due today or later is a plan; an overdue or undated one is not", () => {
      expect(hasPlan(promise(daysAgo(-3)), NOW, "UTC")).toBe(true);
      expect(hasPlan(promise(daysAgo(0)), NOW, "UTC")).toBe(true);
      expect(hasPlan(promise(daysAgo(1)), NOW, "UTC")).toBe(false);
      expect(hasPlan(promise(daysAgo(-30)), NOW, "UTC")).toBe(true);
      expect(hasPlan(promise(daysAgo(-31)), NOW, "UTC")).toBe(false);
      expect(hasPlan(promise(null), NOW, "UTC")).toBe(false);
      expect(hasPlan(contact(), NOW, "UTC")).toBe(false);
    });

    it("'today' is the owner's calendar day, whatever the hour", () => {
      // A 9:00 reminder on Sep 24 in New York, checked at 22:30 that evening (Sep 25 in UTC).
      const thisMorning = reminder(new Date("2026-09-24T13:00:00Z"));
      const evening = new Date("2026-09-25T02:30:00Z");
      expect(hasPlan(thisMorning, evening, NY)).toBe(true);
      expect(hasPlan(thisMorning, evening, "UTC")).toBe(false);
      expect(hasPlan(thisMorning, evening, "Not/AZone")).toBe(false);
    });
  });
});
