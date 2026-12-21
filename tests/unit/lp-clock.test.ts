import { describe, expect, it } from "vitest";
import { LP_STAGES, type LpStage } from "@/domain/enums";
import type { Learned } from "@/domain/history";
import { STALL_DAYS, UNSTICK, stageDays, stallLevel } from "@/domain/lp-clock";
import { ACTIVE_LP_STAGES, nextSteps, type ContactSnapshot } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const all = featuresAt(MAX_LEVEL);
const NY = "America/New_York";
const at = (iso: string) => new Date(iso);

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

/** A prospective LP who has been at `stage` for `atStage` days (null: no clock) and was last spoken to `since` days ago. */
const lp = (stage: LpStage, atStage: number | null, since: number, over: Partial<ContactSnapshot> = {}) =>
  contact({
    roles: ["prospective_lp"],
    lpStage: stage,
    health: since <= 10 ? "fresh" : "warm",
    lastContactAt: daysAgo(since),
    lpStageSince: atStage == null ? null : daysAgo(atStage),
    ...over,
  });

/** What the log holds when a meeting or call was logged `lastAt` days ago, after the stage was set. */
const metSince = (lastAt: number, count = 1): Learned => ({ contactDays: 2, rhythm: null, gapsSinceEdit: 0, deepSinceStage: { count, lastAt: daysAgo(lastAt) } });

const steps = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => nextSteps(c, now, f, tz);
const top = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => steps(c, f, tz, now)[0];
const kinds = (c: ContactSnapshot, f = all) => steps(c, f).map((s) => s.kind);

describe("LP stage clock (spec 0005 §2)", () => {
  it("has a stall threshold and an unstick title for each active stage, and none for committed or passed", () => {
    expect(STALL_DAYS).toEqual({ identified: 30, intro_made: 14, first_meeting: 21, data_room: 30, soft_commit: 21 });
    expect(UNSTICK).toEqual({
      identified: "Reach out directly this week, or take them off the list",
      intro_made: "Offer two times for a first meeting",
      first_meeting: "Send the deck and ask directly whether the fund is a fit",
      data_room: "Ask what's still open and when they'll decide",
      soft_commit: "Send subscription docs with a closing date",
    });
    expect(Object.keys(STALL_DAYS).sort()).toEqual([...ACTIVE_LP_STAGES].sort());
  });

  describe("stageDays", () => {
    it("is null when the clock is unknown, and 0 on the day the stage was set", () => {
      expect(stageDays(null, NOW, "UTC")).toBeNull();
      expect(stageDays(undefined, NOW, "UTC")).toBeNull();
      expect(stageDays(at("2026-09-24T00:05:00Z"), NOW, "UTC")).toBe(0);
      expect(stageDays(daysAgo(42), NOW, "UTC")).toBe(42);
    });

    it("counts calendar days across midnight in the owner's zone, not UTC and not 24-hour periods", () => {
      // Set at 23:30 on Sep 23 in New York; it is 09:00 on Sep 24 there, 9.5 hours later.
      expect(stageDays(at("2026-09-24T03:30:00Z"), at("2026-09-24T13:00:00Z"), NY)).toBe(1);
      expect(stageDays(at("2026-09-24T03:30:00Z"), at("2026-09-24T13:00:00Z"), "UTC")).toBe(0);
      // Set at 00:30 on Sep 23: one day old at 23:30 on Sep 24, two an hour later.
      expect(stageDays(at("2026-09-23T04:30:00Z"), at("2026-09-25T03:30:00Z"), NY)).toBe(1);
      expect(stageDays(at("2026-09-23T04:30:00Z"), at("2026-09-25T04:30:00Z"), NY)).toBe(2);
    });

    it("stays a calendar count across daylight-saving changes", () => {
      // Spring forward (Mar 8): Mar 1 00:30 EST to Mar 22 00:10 EDT is 21 calendar days, but under 21 x 24 hours.
      expect(stageDays(at("2026-03-01T05:30:00Z"), at("2026-03-22T04:10:00Z"), NY)).toBe(21);
      // Fall back (Nov 1): Oct 20 23:30 EDT to Nov 10 00:10 EST is 21 calendar days, 20 days and under 2 hours apart.
      expect(stageDays(at("2026-10-21T03:30:00Z"), at("2026-11-10T05:10:00Z"), NY)).toBe(21);
    });

    it("falls back to UTC for an unknown timezone", () => {
      expect(stageDays(at("2026-09-24T03:30:00Z"), at("2026-09-24T13:00:00Z"), "Not/AZone")).toBe(0);
    });
  });

  describe("stallLevel", () => {
    it.each(Object.entries(STALL_DAYS) as [LpStage, number][])("%s: none before %i days, stalled from it, stuck from twice it", (stage, limit) => {
      expect(stallLevel(stage, 0)).toBe("none");
      expect(stallLevel(stage, limit - 1)).toBe("none");
      expect(stallLevel(stage, limit)).toBe("stalled");
      expect(stallLevel(stage, 2 * limit - 1)).toBe("stalled");
      expect(stallLevel(stage, 2 * limit)).toBe("stuck");
      expect(stallLevel(stage, 10 * limit)).toBe("stuck");
    });

    it("is none without a clock, and for stages a raise ends at", () => {
      for (const stage of LP_STAGES) expect(stallLevel(stage, null)).toBe("none");
      expect(stallLevel("committed", 400)).toBe("none");
      expect(stallLevel("passed", 400)).toBe("none");
    });
  });
});

describe("the raise with a stage clock (spec 0005 §2)", () => {
  const softCommit = { kind: "raise_next", title: "Send subscription docs and confirm the amount", why: "In your raise at Soft commit; you were in touch 5 days ago. Next milestone: Committed.", urgency: "later", score: 20, nextStage: "committed" };
  const firstMeeting = { kind: "advance_lp", title: "Send the deck and offer data room access", why: "In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.", urgency: "soon", score: 70, nextStage: "data_room" };

  describe("stall", () => {
    it("LS-8: a soft commit stuck 42 days and touched 5 days ago scores 62; stalled 25 days scores 40", () => {
      expect(steps(lp("soft_commit", 42, 5))).toStrictEqual([
        { kind: "advance_lp", title: "Send subscription docs with a closing date", why: "At Soft commit for at least 42 days; you last spoke 5 days ago. Next milestone: Committed.", urgency: "soon", score: 62, nextStage: "committed", learned: true },
      ]);
      expect(steps(lp("soft_commit", 25, 5))).toStrictEqual([
        { kind: "advance_lp", title: "Send subscription docs with a closing date", why: "At Soft commit for at least 25 days; you last spoke 5 days ago. Next milestone: Committed.", urgency: "soon", score: 40, nextStage: "committed", learned: true },
      ]);
    });

    it("LS-8: a dated reminder silences both", () => {
      const planned = { openReminders: [{ id: "r", reason: "Closing call", dueAt: daysAgo(-6) }] };
      expect(steps(lp("soft_commit", 42, 5, planned))).toStrictEqual([softCommit]);
      expect(steps(lp("soft_commit", 25, 5, planned))).toStrictEqual([softCommit]);
    });

    it("a promise due today or later is a plan too; a past-due reminder is not", () => {
      const promised = lp("soft_commit", 42, 5, { openFollowUps: [{ id: "f", description: "Send the side letter", dueAt: daysAgo(-3) }] });
      expect(steps(promised).map((s) => [s.kind, s.score])).toEqual([["promise_soon", 45], ["raise_next", 20]]);
      const lapsed = lp("soft_commit", 42, 5, { openReminders: [{ id: "r", reason: "Closing call", dueAt: daysAgo(2) }] });
      expect(steps(lapsed).map((s) => [s.kind, s.score])).toEqual([["reminder", 97], ["advance_lp", 62]]);
    });

    it("untouched for 10 days or more: 75 when stalled, 78 when stuck", () => {
      expect(steps(lp("first_meeting", 21, 12))).toStrictEqual([
        { kind: "advance_lp", title: "Send the deck and ask directly whether the fund is a fit", why: "At First meeting for at least 21 days; you last spoke 12 days ago. Next milestone: Data room.", urgency: "soon", score: 75, nextStage: "data_room", learned: true },
      ]);
      expect(top(lp("first_meeting", 42, 12))).toMatchObject({ score: 78, urgency: "soon", why: "At First meeting for at least 42 days; you last spoke 12 days ago. Next milestone: Data room." });
      expect(top(lp("identified", 30, 12))).toMatchObject({ title: "Reach out directly this week, or take them off the list", score: 75, urgency: "soon", nextStage: "intro_made" });
    });

    it("is urgent now at data room and soft commit, or when the schedule says due", () => {
      expect(top(lp("data_room", 30, 12))).toMatchObject({ title: "Ask what's still open and when they'll decide", score: 75, urgency: "now", nextStage: "soft_commit" });
      expect(top(lp("data_room", 60, 12))).toMatchObject({ score: 78, urgency: "now" });
      expect(top(lp("soft_commit", 21, 12))).toMatchObject({ score: 75, urgency: "now" });
      // Touched 5 days ago, but due by a 4-day schedule: it counts as untouched.
      expect(top(lp("intro_made", 14, 5, { cadenceDays: 4, health: "due" }))).toMatchObject({ title: "Offer two times for a first meeting", score: 75, urgency: "now", why: "At Intro made for at least 14 days; you last spoke 5 days ago. Next milestone: First meeting." });
      // Touched lately, a late stage is still only "soon".
      expect(top(lp("data_room", 60, 5))).toMatchObject({ score: 62, urgency: "soon" });
    });

    it("off one day short of the threshold, and without a clock: today's step exactly", () => {
      expect(steps(lp("first_meeting", 20, 12))).toStrictEqual([firstMeeting]);
      expect(steps(lp("first_meeting", null, 12))).toStrictEqual([firstMeeting]);
      expect(steps(lp("first_meeting", 400, 12, { lpStageSince: undefined }))).toStrictEqual([firstMeeting]);
      expect(steps(lp("soft_commit", 20, 5))).toStrictEqual([softCommit]);
    });

    it("counts the stage's days on the owner's calendar", () => {
      // Set at 22:30 on Feb 28 in New York (Mar 1 in UTC); noon on Mar 21 is day 21 there and day 20 in UTC.
      const c = lp("first_meeting", null, 0, { health: "warm", lastContactAt: at("2026-03-09T16:00:00Z"), lpStageSince: at("2026-03-01T03:30:00Z") });
      const noon = at("2026-03-21T16:00:00Z");
      expect(top(c, all, NY, noon)).toMatchObject({ score: 75, why: "At First meeting for at least 21 days; you last spoke 12 days ago. Next milestone: Data room." });
      expect(top(c, all, "UTC", noon)).toMatchObject({ score: 70, why: "In your raise at First meeting; last touch 12 days ago. Next milestone: Data room." });
    });

    it("leaves the cold and nothing-logged branches alone", () => {
      expect(steps(lp("first_meeting", 200, 200, { health: "cold" }))).toStrictEqual([
        { kind: "advance_lp", title: "Re-engage: share a fund update and ask if it's still a fit", why: "In your raise at First meeting, but it's been about 7 months.", urgency: "now", score: 80 },
      ]);
      expect(steps(lp("identified", 90, 0, { health: "never", lastContactAt: null }))).toStrictEqual([
        { kind: "advance_lp", title: "Find a warm intro, or reach out directly", why: "In your raise at Identified; nothing logged yet. Next milestone: Intro made.", urgency: "soon", score: 60, nextStage: "intro_made" },
      ]);
    });

    it("family and friends at Identified keep the personal pitch", () => {
      const dad = (since: number, stage: LpStage = "identified") => top(lp(stage, 30, since, { name: "Dad", roles: ["family", "prospective_lp"] }));
      expect(dad(12)).toMatchObject({ title: "Tell them about the fund and ask if they'd like to hear more", score: 75, why: "At Identified for at least 30 days; you last spoke 12 days ago. Next milestone: Intro made." });
      expect(dad(5)).toMatchObject({ title: "Tell them about the fund and ask if they'd like to hear more", score: 40 });
      expect(dad(5, "intro_made")).toMatchObject({ title: "Offer two times for a first meeting", score: 62 });
    });

    it("off before the LP tools unlock, and under a pending intro", () => {
      expect(kinds(lp("soft_commit", 42, 5), featuresAt(4))).toEqual(["all_good"]);
      expect(kinds(lp("soft_commit", 42, 12, { introducedBy: { name: "Helen", at: daysAgo(3) } }))).toEqual(["meet_intro"]);
    });
  });

  describe("catch-up", () => {
    const deck = "Send the deck and offer data room access";

    it("LS-8: a meeting the day after 'Intro made' yields the first-meeting step, aiming for First meeting", () => {
      const met = lp("intro_made", 4, 3, { learned: metSince(3) });
      expect(steps(met)).toStrictEqual([
        { kind: "raise_next", title: deck, why: "You met or spoke 3 days ago, but the stage still says Intro made.", urgency: "later", score: 20, nextStage: "first_meeting", learned: true },
      ]);
    });

    it("applies at Identified too, skipping straight to First meeting, and keeps the momentum branch's score and urgency", () => {
      expect(steps(lp("identified", 20, 12, { learned: metSince(12) }))).toStrictEqual([
        { kind: "advance_lp", title: deck, why: "You met or spoke 12 days ago, but the stage still says Identified.", urgency: "soon", score: 70, nextStage: "first_meeting", learned: true },
      ]);
      const due = top(lp("intro_made", 6, 5, { cadenceDays: 4, health: "due", learned: metSince(5, 2) }));
      expect(due).toMatchObject({ kind: "advance_lp", title: deck, urgency: "now", score: 70, nextStage: "first_meeting" });
      expect(top(lp("identified", 1, 0, { learned: metSince(0) })).why).toBe("You met or spoke today, but the stage still says Identified.");
    });

    it("comes before a stall, and is not silenced by a plan", () => {
      const stuck = lp("intro_made", 40, 5, { learned: metSince(8) });
      expect(top(stuck)).toMatchObject({ kind: "raise_next", title: deck, score: 20, why: "You met or spoke 8 days ago, but the stage still says Intro made." });
      expect(top({ ...stuck, learned: null })).toMatchObject({ kind: "advance_lp", title: "Offer two times for a first meeting", score: 62 });
      const planned = lp("intro_made", 4, 3, { learned: metSince(3), openReminders: [{ id: "r", reason: "Send dates", dueAt: daysAgo(-2) }] });
      expect(top(planned)).toMatchObject({ title: deck, nextStage: "first_meeting" });
    });

    it("off at First meeting and later: the stage has caught up already", () => {
      expect(steps(lp("first_meeting", 4, 12, { learned: metSince(3) }))).toStrictEqual([
        { kind: "advance_lp", title: deck, why: "In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.", urgency: "soon", score: 70, nextStage: "data_room" },
      ]);
      for (const stage of ["data_room", "soft_commit"] as const) {
        const s = top(lp(stage, 4, 3, { learned: metSince(3) }));
        expect(s.learned).toBeUndefined();
        expect(s.why).toMatch(/^In your raise at /);
      }
    });

    it("off for family and friends", () => {
      const s = top(lp("identified", 4, 3, { roles: ["friend", "prospective_lp"], learned: metSince(3) }));
      expect(s).toStrictEqual({ kind: "raise_next", title: "Tell them about the fund and ask if they'd like to hear more", why: "In your raise at Identified; you were in touch 3 days ago. Next milestone: Intro made.", urgency: "later", score: 20, nextStage: "intro_made" });
    });

    it("off in the cold branch", () => {
      expect(top(lp("intro_made", 90, 80, { health: "cold", learned: metSince(80) }))).toStrictEqual({
        kind: "advance_lp",
        title: "Re-engage: share a fund update and ask if it's still a fit",
        why: "In your raise at Intro made, but it's been about 3 months.",
        urgency: "now",
        score: 80,
      });
    });

    it("off under a pending intro", () => {
      const s = steps(lp("identified", 10, 8, { learned: metSince(8), introducedBy: { name: "Helen", at: daysAgo(2) } }));
      expect(s).toEqual([expect.objectContaining({ kind: "meet_intro", title: "Reply to Helen's intro and book a first meeting", nextStage: "intro_made" })]);
    });

    it("off before the LP tools unlock", () => {
      expect(kinds(lp("intro_made", 4, 3, { learned: metSince(3) }), featuresAt(4))).toEqual(["all_good"]);
    });

    it("emails and messages never trigger it: only meetings and calls set deepSinceStage", () => {
      const emailed: Learned = { contactDays: 3, rhythm: null, gapsSinceEdit: 0, deepSinceStage: null };
      expect(steps(lp("intro_made", 4, 3, { learned: emailed }))).toStrictEqual([
        { kind: "raise_next", title: "Book a first meeting", why: "In your raise at Intro made; you were in touch 3 days ago. Next milestone: First meeting.", urgency: "later", score: 20, nextStage: "first_meeting" },
      ]);
    });
  });
});
