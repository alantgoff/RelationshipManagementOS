import { describe, expect, it } from "vitest";
import { dealSteps, sourceLoopSteps, type DealSnapshot, type SourcedDeal } from "@/domain/deal-steps";
import type { DealStage } from "@/domain/enums";
import type { ContactSnapshot, NextStep } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const at = (iso: string) => new Date(iso);
const all = featuresAt(MAX_LEVEL);
const NY = "America/New_York";
const CO = { companyId: "co1", company: "Halcyon" };

function contact(over: Partial<ContactSnapshot> = {}): ContactSnapshot {
  return {
    id: "p1",
    name: "Priya",
    health: "warm",
    cadenceDays: 21,
    lastContactAt: daysAgo(15),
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

function deal(over: Partial<DealSnapshot> = {}): DealSnapshot {
  return { ...CO, stage: "new", stageSince: daysAgo(0), revisitOn: null, sourceName: null, lastContactAt: null, lastMeetingAt: null, ...over };
}

/** The deal's steps for Priya, its lead contact. */
const of = (d: Partial<DealSnapshot>, over: Partial<ContactSnapshot> = {}, tz = "UTC", now = NOW) => dealSteps(contact({ deal: deal(d), ...over }), now, tz, all);
/** One deal step about Halcyon, exactly. */
const step = (title: string, why: string, urgency: NextStep["urgency"], score: number, extra: Partial<NextStep> = {}) => [{ kind: "deal", title, why, urgency, score, ...CO, ...extra }];

describe("steps from a deal, for its lead contact (spec 0007 section 3, VC-3)", () => {
  describe("New", () => {
    const reachOut = (n: string) => step("Reach out to Halcyon", `New in your deal flow ${n}; nothing logged yet.`, "soon", 58);

    it("a meeting or call since the deal offers the move to Met in one tap", () => {
      const spoke = (ago: string) => step("Move Halcyon to Met", `You spoke ${ago}, but the deal still says New.`, "soon", 64, { dealStageTo: "met" });
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(2), lastContactAt: daysAgo(2) })).toStrictEqual(spoke("2 days ago"));
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(0), lastContactAt: daysAgo(0) })).toStrictEqual(spoke("today"));
      // An email after the call doesn't change what is owed.
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(4), lastContactAt: daysAgo(1) })).toStrictEqual(spoke("4 days ago"));
    });

    it("'since the deal' reaches 3 days back from the day the stage started, and no further", () => {
      // The stage started 5 days ago: day 8 is 3 days before it, day 9 is 4.
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(8), lastContactAt: daysAgo(8) })).toStrictEqual(
        step("Move Halcyon to Met", "You spoke 8 days ago, but the deal still says New.", "soon", 64, { dealStageTo: "met" }),
      );
      expect(of({ stageSince: daysAgo(5), lastContactAt: daysAgo(8) })).toStrictEqual(step("Book a first call with Halcyon", "You reached out 8 days ago; no call yet.", "later", 30));
      // A note sent before that is not reaching out about this deal, but it is on file: never "nothing logged".
      expect(of({ stageSince: daysAgo(5), lastContactAt: daysAgo(9) })).toStrictEqual(
        step("Reach out to Halcyon", "New in your deal flow 5 days ago; you were last in touch 9 days ago.", "soon", 58),
      );
    });

    it("a call in the two weeks before the deal was started is the first call: the deal is often recorded afterwards", () => {
      const spoke = (ago: string) => step("Move Halcyon to Met", `You spoke ${ago}, but the deal still says New.`, "soon", 64, { dealStageTo: "met" });
      // The call was on Monday and the company went into the deal flow on Friday.
      expect(of({ stageSince: daysAgo(0), lastMeetingAt: daysAgo(4), lastContactAt: daysAgo(4) })).toStrictEqual(spoke("4 days ago"));
      // Two weeks are counted back from the day the deal was started, so the same call keeps counting as days pass.
      expect(of({ stageSince: daysAgo(0), lastMeetingAt: daysAgo(12), lastContactAt: daysAgo(12) })).toStrictEqual(spoke("12 days ago"));
      expect(of({ stageSince: daysAgo(3), lastMeetingAt: daysAgo(15), lastContactAt: daysAgo(15) })).toStrictEqual(spoke("15 days ago"));
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(19), lastContactAt: daysAgo(19) })).toStrictEqual(spoke("19 days ago"));
      // Older than that, it is someone the owner knew before: reach out, and say when they last spoke.
      expect(of({ stageSince: daysAgo(5), lastMeetingAt: daysAgo(20), lastContactAt: daysAgo(20) })).toStrictEqual(
        step("Reach out to Halcyon", "New in your deal flow 5 days ago; you were last in touch 20 days ago.", "soon", 58),
      );
      expect(of({ stageSince: daysAgo(7), lastMeetingAt: daysAgo(300), lastContactAt: daysAgo(300) })).toStrictEqual(
        step("Reach out to Halcyon", "New in your deal flow 7 days ago; you were last in touch 300 days ago.", "now", 66),
      );
    });

    it("only email or messages since the deal: book the call, press once it has been quiet 7 days, and urgently after 14", () => {
      const book = (ago: string, urgency: NextStep["urgency"], score: number) => step("Book a first call with Halcyon", `You reached out ${ago}; no call yet.`, urgency, score);
      expect(of({ stageSince: daysAgo(10), lastContactAt: daysAgo(6) })).toStrictEqual(book("6 days ago", "later", 30));
      // An unanswered first note must not drop the founder off every list: it crosses This week's bar of 60.
      expect(of({ stageSince: daysAgo(10), lastContactAt: daysAgo(7) })).toStrictEqual(book("7 days ago", "soon", 62));
      expect(of({ stageSince: daysAgo(20), lastContactAt: daysAgo(13) })).toStrictEqual(book("13 days ago", "soon", 62));
      expect(of({ stageSince: daysAgo(20), lastContactAt: daysAgo(14) })).toStrictEqual(book("14 days ago", "now", 68));
      // Someone vouched for this one, so the nudge comes sooner: 5 days, then 10.
      const sent = { sourceName: "Paul", stageSince: daysAgo(20) };
      expect(of({ ...sent, lastContactAt: daysAgo(4) })).toStrictEqual(book("4 days ago", "later", 30));
      expect(of({ ...sent, lastContactAt: daysAgo(5) })).toStrictEqual(book("5 days ago", "soon", 62));
      expect(of({ ...sent, lastContactAt: daysAgo(10) })).toStrictEqual(book("10 days ago", "now", 68));
      // A meeting from before the deal is not the first call.
      expect(of({ stageSince: daysAgo(10), lastMeetingAt: daysAgo(40), lastContactAt: daysAgo(1) })).toStrictEqual(book("yesterday", "later", 30));
    });

    it("quiet runs from the later of the stage starting and the last conversation", () => {
      // An email two days before the deal was logged: the quiet week starts with the deal.
      expect(of({ stageSince: daysAgo(6), lastContactAt: daysAgo(8) })).toStrictEqual(step("Book a first call with Halcyon", "You reached out 8 days ago; no call yet.", "later", 30));
      expect(of({ stageSince: daysAgo(7), lastContactAt: daysAgo(9) })).toStrictEqual(step("Book a first call with Halcyon", "You reached out 9 days ago; no call yet.", "soon", 62));
      // Diligence that started 10 days ago is 10 days quiet, however long ago the last conversation was.
      expect(of({ stage: "diligence", stageSince: daysAgo(10), lastContactAt: daysAgo(30) })).toStrictEqual(
        step("Move Halcyon's diligence forward", "In diligence for 10 days; last conversation 30 days ago.", "soon", 70),
      );
      expect(of({ stage: "diligence", stageSince: daysAgo(30), lastContactAt: daysAgo(3) })).toStrictEqual([]);
    });

    it("nothing since the deal, sent by someone: take the intro now", () => {
      const take = (ago: string) => step("Take Paul's intro to Halcyon", `Paul sent you Halcyon ${ago}.`, "now", 84);
      expect(of({ stageSince: daysAgo(2), sourceName: "Paul" })).toStrictEqual(take("2 days ago"));
      expect(of({ stageSince: daysAgo(0), sourceName: "Paul" })).toStrictEqual(take("today"));
      expect(of({ stageSince: daysAgo(1), sourceName: "Paul" })).toStrictEqual(take("yesterday"));
      // A conversation from long before the deal changes nothing.
      expect(of({ stageSince: daysAgo(2), sourceName: "Paul", lastContactAt: daysAgo(30), lastMeetingAt: daysAgo(30) })).toStrictEqual(take("2 days ago"));
    });

    it("once the owner has written or spoken to them, the intro has been taken", () => {
      const sent = { stageSince: daysAgo(2), sourceName: "Paul", lastContactAt: daysAgo(1) };
      expect(of(sent)).toStrictEqual(step("Book a first call with Halcyon", "You reached out yesterday; no call yet.", "later", 30));
      expect(of({ ...sent, lastMeetingAt: daysAgo(1) })).toStrictEqual(step("Move Halcyon to Met", "You spoke yesterday, but the deal still says New.", "soon", 64, { dealStageTo: "met" }));
    });

    it("nothing since the deal and nobody sent it: reach out, and now after a week at New", () => {
      expect(of({ stageSince: daysAgo(0) })).toStrictEqual(reachOut("today"));
      expect(of({ stageSince: daysAgo(6) })).toStrictEqual(reachOut("6 days ago"));
      expect(of({ stageSince: daysAgo(7) })).toStrictEqual(step("Reach out to Halcyon", "New in your deal flow 7 days ago; nothing logged yet.", "now", 66));
    });
  });

  describe("Met", () => {
    const decide = "Decide on Halcyon: a next meeting, or a clear pass";

    const open = { dealOffer: "open" as const };

    it("with no meeting logged it goes by the stage: under 7 days follow up; 7 to 13 decide; 14 or more a slow no", () => {
      const followUp = (ago: string) => step("Send Halcyon a follow-up and decide the next step", `At Met since ${ago}.`, "later", 30);
      expect(of({ stage: "met", stageSince: daysAgo(0) })).toStrictEqual(followUp("today"));
      expect(of({ stage: "met", stageSince: daysAgo(6) })).toStrictEqual(followUp("6 days ago"));
      expect(of({ stage: "met", stageSince: daysAgo(7) })).toStrictEqual(step(decide, "It's been 7 days at Met.", "soon", 68, open));
      expect(of({ stage: "met", stageSince: daysAgo(13) })).toStrictEqual(step(decide, "It's been 13 days at Met.", "soon", 68, open));
      expect(of({ stage: "met", stageSince: daysAgo(14) })).toStrictEqual(step(decide, "14 days at Met: founders remember a slow no.", "now", 76, open));
      // An email is not the meeting.
      expect(of({ stage: "met", stageSince: daysAgo(14), lastContactAt: daysAgo(1) })).toStrictEqual(step(decide, "14 days at Met: founders remember a slow no.", "now", 76, open));
    });

    it("goes by when they last spoke, not by when the stage was recorded", () => {
      const spoke = (n: number) => ({ lastMeetingAt: daysAgo(n), lastContactAt: daysAgo(n) });
      // The one-tap move, today, for a call held 8 days ago: the decision has been owed for 8 days.
      expect(of({ stage: "met", stageSince: daysAgo(0), ...spoke(8) })).toStrictEqual(step(decide, "It's been 8 days since you last spoke.", "soon", 68, open));
      expect(of({ stage: "met", stageSince: daysAgo(0), ...spoke(14) })).toStrictEqual(step(decide, "14 days since you last spoke: founders remember a slow no.", "now", 76, open));
      expect(of({ stage: "met", stageSince: daysAgo(3), ...spoke(5) })).toStrictEqual(step("Send Halcyon a follow-up and decide the next step", "You spoke 5 days ago.", "later", 30));
      // A second meeting buys a week: nobody is told off the day after they talked.
      expect(of({ stage: "met", stageSince: daysAgo(14), ...spoke(1) })).toStrictEqual(step("Send Halcyon a follow-up and decide the next step", "You spoke yesterday.", "later", 30));
    });

    it("a meeting more than two weeks before the stage was set is not the one it records", () => {
      // Met at a conference a year ago; put at Met today.
      expect(of({ stage: "met", stageSince: daysAgo(0), lastMeetingAt: daysAgo(365), lastContactAt: daysAgo(365) })).toStrictEqual(
        step("Send Halcyon a follow-up and decide the next step", "At Met since today.", "later", 30),
      );
      expect(of({ stage: "met", stageSince: daysAgo(7), lastMeetingAt: daysAgo(22), lastContactAt: daysAgo(22) })).toStrictEqual(step(decide, "It's been 7 days at Met.", "soon", 68, open));
      expect(of({ stage: "met", stageSince: daysAgo(7), lastMeetingAt: daysAgo(21), lastContactAt: daysAgo(21) })).toStrictEqual(
        step(decide, "21 days since you last spoke: founders remember a slow no.", "now", 76, open),
      );
    });
  });

  describe("Diligence, Partner meeting, Term sheet", () => {
    it("diligence quiet 7 days needs moving forward; now once it has been 21 days at the stage", () => {
      const move = (n: number, ago: string, urgency: NextStep["urgency"], score: number) => step("Move Halcyon's diligence forward", `In diligence for ${n} days; last conversation ${ago}.`, urgency, score);
      expect(of({ stage: "diligence", stageSince: daysAgo(20), lastContactAt: daysAgo(6) })).toStrictEqual([]);
      expect(of({ stage: "diligence", stageSince: daysAgo(20), lastContactAt: daysAgo(7) })).toStrictEqual(move(20, "7 days ago", "soon", 70));
      expect(of({ stage: "diligence", stageSince: daysAgo(21), lastContactAt: daysAgo(7) })).toStrictEqual(move(21, "7 days ago", "now", 77));
      // Three weeks in but in touch this week: nothing to press.
      expect(of({ stage: "diligence", stageSince: daysAgo(21), lastContactAt: daysAgo(6) })).toStrictEqual([]);
      // Nothing logged with anyone there: "since" is the time at the stage.
      expect(of({ stage: "diligence", stageSince: daysAgo(6) })).toStrictEqual([]);
      expect(of({ stage: "diligence", stageSince: daysAgo(7) })).toStrictEqual(move(7, "7 days ago", "soon", 70));
    });

    it("a partner meeting quiet 3 days owes an answer", () => {
      const answer = (n: number) => step("Give Halcyon an answer after the partner meeting", `At partner meeting for ${n} days.`, "now", 82);
      expect(of({ stage: "partner_meeting", stageSince: daysAgo(2) })).toStrictEqual([]);
      expect(of({ stage: "partner_meeting", stageSince: daysAgo(3) })).toStrictEqual(answer(3));
      expect(of({ stage: "partner_meeting", stageSince: daysAgo(9), lastContactAt: daysAgo(2) })).toStrictEqual([]);
      expect(of({ stage: "partner_meeting", stageSince: daysAgo(9), lastContactAt: daysAgo(3) })).toStrictEqual(answer(9));
    });

    it("a term sheet quiet 2 days needs closing", () => {
      const close = (n: number) => step("Close Halcyon: where is the term sheet?", `Term sheet out for ${n} days.`, "now", 88);
      expect(of({ stage: "term_sheet", stageSince: daysAgo(1) })).toStrictEqual([]);
      expect(of({ stage: "term_sheet", stageSince: daysAgo(2) })).toStrictEqual(close(2));
      expect(of({ stage: "term_sheet", stageSince: daysAgo(6), lastContactAt: daysAgo(1) })).toStrictEqual([]);
      expect(of({ stage: "term_sheet", stageSince: daysAgo(6), lastContactAt: daysAgo(2) })).toStrictEqual(close(6));
    });
  });

  describe("Tracking", () => {
    const check = (why: string, urgency: NextStep["urgency"], score: number) => step("Check back with Halcyon", why, urgency, score);
    const tracking = (revisitOn: string | null, over: Partial<DealSnapshot> = {}) => of({ stage: "tracking", stageSince: daysAgo(80), revisitOn, ...over });

    it("comes up a week before the day, and is due now from the day itself", () => {
      expect(tracking("2026-10-02")).toStrictEqual([]);
      expect(tracking("2026-10-01")).toStrictEqual(check("You planned to check back on Oct 1.", "soon", 62));
      expect(tracking("2026-09-25")).toStrictEqual(check("You planned to check back on Sep 25.", "soon", 62));
      expect(tracking("2026-09-24")).toStrictEqual(check("You planned to check back on Sep 24.", "now", 72));
      expect(tracking("2026-09-23")).toStrictEqual(check("You planned to check back on Sep 23; that was yesterday.", "now", 72));
      expect(tracking("2026-09-19")).toStrictEqual(check("You planned to check back on Sep 19; that was 5 days ago.", "now", 72));
    });

    it("once the owner has checked back, what is left is the decision, and it is no longer urgent", () => {
      const decide = (ago: string) => step("Decide on Halcyon: back in the pipeline, a new day, or a pass", `You checked back ${ago}.`, "soon", 62, { dealOffer: "open" });
      // The day was 5 days ago and the call was yesterday.
      expect(tracking("2026-09-19", { lastContactAt: daysAgo(1), lastMeetingAt: daysAgo(1) })).toStrictEqual(decide("yesterday"));
      expect(tracking("2026-09-24", { lastContactAt: daysAgo(0) })).toStrictEqual(decide("today"));
      // The window opens a week before the day: Sep 24 is 7 days before Oct 1.
      expect(tracking("2026-10-01", { lastContactAt: daysAgo(0) })).toStrictEqual(decide("today"));
      expect(tracking("2026-09-25", { lastContactAt: daysAgo(6) })).toStrictEqual(decide("6 days ago"));
      // A conversation from before the window is not the check-back.
      expect(tracking("2026-10-01", { lastContactAt: daysAgo(1) })).toStrictEqual(check("You planned to check back on Oct 1.", "soon", 62));
      expect(tracking("2026-09-19", { lastContactAt: daysAgo(13) })).toStrictEqual(check("You planned to check back on Sep 19; that was 5 days ago.", "now", 72));
      expect(tracking("2026-09-19", { lastContactAt: daysAgo(12) })).toStrictEqual(decide("12 days ago"));
    });

    it("picking a new day answers the decision: the call that led to it is not the next check-back", () => {
      const decide = (ago: string) => step("Decide on Halcyon: back in the pipeline, a new day, or a pass", `You checked back ${ago}.`, "soon", 62, { dealOffer: "open" });
      // Checked back yesterday, a day late, and picked a new day today: within a week of the call, or not.
      const picked = (revisitOn: string, over: Partial<DealSnapshot> = {}) => tracking(revisitOn, { lastContactAt: daysAgo(1), revisitSetAt: daysAgo(0), ...over });
      for (const day of ["2026-09-26", "2026-09-29", "2026-09-30", "2026-10-02", "2026-10-24"]) expect(picked(day)).toStrictEqual([]);
      // Parked today after a call today, to look again in five days.
      expect(tracking("2026-09-29", { stageSince: daysAgo(0), lastContactAt: daysAgo(0) })).toStrictEqual([]);
      // A day picked that close is reminded of the day before, on the day, and after it.
      const later = (daysSince: number, revisitOn = "2026-09-24") => tracking(revisitOn, { lastContactAt: daysAgo(daysSince), revisitSetAt: daysAgo(daysSince) });
      expect(later(3, "2026-09-26")).toStrictEqual([]);
      expect(later(4, "2026-09-25")).toStrictEqual(check("You planned to check back on Sep 25.", "soon", 62));
      expect(later(5)).toStrictEqual(check("You planned to check back on Sep 24.", "now", 72));
      expect(later(6, "2026-09-23")).toStrictEqual(check("You planned to check back on Sep 23; that was yesterday.", "now", 72));
      // A conversation on a day after the day was picked is the check-back, however close the day is.
      expect(tracking("2026-09-28", { lastContactAt: daysAgo(0), revisitSetAt: daysAgo(1) })).toStrictEqual(decide("today"));
    });

    it("goes by the day alone: no day, no step; no stage clock, still a step", () => {
      expect(tracking(null)).toStrictEqual([]);
      expect(tracking("2026-09-24", { stageSince: null })).toStrictEqual(check("You planned to check back on Sep 24.", "now", 72));
    });
  });

  describe("Passed, Invested, Lost", () => {
    const tell = (ago: string) => step("Tell Priya it's a pass, and why", `You passed on Halcyon ${ago}; nothing logged with them since.`, "soon", 63, { dealOffer: "told" });

    it("a pass is owed to the founder for 14 days", () => {
      expect(of({ stage: "passed", stageSince: daysAgo(0) })).toStrictEqual(tell("today"));
      expect(of({ stage: "passed", stageSince: daysAgo(14) })).toStrictEqual(tell("14 days ago"));
      expect(of({ stage: "passed", stageSince: daysAgo(15) })).toStrictEqual([]);
    });

    it("until a conversation on or after the day of the pass", () => {
      expect(of({ stage: "passed", stageSince: daysAgo(3), lastContactAt: daysAgo(4), lastMeetingAt: daysAgo(4) })).toStrictEqual(tell("3 days ago"));
      // Earlier the same day still counts: the pass is dated to the day.
      expect(of({ stage: "passed", stageSince: daysAgo(3), lastContactAt: new Date(daysAgo(3).getTime() - 6 * 3_600_000) })).toStrictEqual([]);
      expect(of({ stage: "passed", stageSince: daysAgo(3), lastContactAt: daysAgo(1) })).toStrictEqual([]);
    });

    it("or until the owner says they already know: the pass is often recorded after the call that gave it", () => {
      const before = { stage: "passed" as const, stageSince: daysAgo(1), lastContactAt: daysAgo(2), lastMeetingAt: daysAgo(2) };
      expect(of(before)).toStrictEqual(tell("yesterday"));
      expect(of({ ...before, toldAt: daysAgo(0) })).toStrictEqual([]);
      expect(of({ stage: "passed", stageSince: daysAgo(10), toldAt: daysAgo(10) })).toStrictEqual([]);
    });

    it("an investment or a lost deal proposes nothing", () => {
      for (const stage of ["won", "lost"] as const) {
        for (const n of [0, 3, 14, 60]) expect(of({ stage, stageSince: daysAgo(n), sourceName: "Paul" })).toStrictEqual([]);
      }
    });
  });

  it("with no stage clock there is nothing true to say", () => {
    for (const stage of ["new", "met", "diligence", "partner_meeting", "term_sheet", "passed"] as const) {
      expect(of({ stage, stageSince: null, sourceName: "Paul", lastContactAt: daysAgo(20), lastMeetingAt: daysAgo(20) })).toStrictEqual([]);
    }
  });

  describe("calendar days in the owner's timezone", () => {
    it("counts days at a stage across midnight in the owner's zone, not UTC", () => {
      // Moved to Met at 23:30 on Sep 16 in New York (Sep 17 in UTC); it is now 09:00 on Sep 23 there.
      const moved = { stage: "met" as const, stageSince: at("2026-09-17T03:30:00Z") };
      const morning = at("2026-09-23T13:00:00Z");
      expect(of(moved, {}, NY, morning)).toStrictEqual(step("Decide on Halcyon: a next meeting, or a clear pass", "It's been 7 days at Met.", "soon", 68, { dealOffer: "open" }));
      expect(of(moved, {}, "UTC", morning)).toStrictEqual(step("Send Halcyon a follow-up and decide the next step", "At Met since 6 days ago.", "later", 30));
      expect(of(moved, {}, "Not/AZone", morning)).toStrictEqual(of(moved, {}, "UTC", morning));
    });

    it("'since the deal' and the check-back day are the owner's days too", () => {
      // The deal was logged at 23:30 on Sep 23 in New York (Sep 24 in UTC); the email went on Sep 20 either way.
      const logged = { stageSince: at("2026-09-24T03:30:00Z"), lastContactAt: at("2026-09-20T12:00:00Z") };
      expect(of(logged, {}, NY)).toStrictEqual(step("Book a first call with Halcyon", "You reached out 4 days ago; no call yet.", "later", 30));
      expect(of(logged, {}, "UTC")).toStrictEqual(step("Reach out to Halcyon", "New in your deal flow today; you were last in touch 4 days ago.", "soon", 58));
      // 22:30 on Sep 24 in New York is already Sep 25 in UTC.
      const evening = at("2026-09-25T02:30:00Z");
      const tracked = { stage: "tracking" as const, revisitOn: "2026-09-24" };
      expect(of(tracked, {}, NY, evening)).toStrictEqual(step("Check back with Halcyon", "You planned to check back on Sep 24.", "now", 72));
      expect(of(tracked, {}, "UTC", evening)).toStrictEqual(step("Check back with Halcyon", "You planned to check back on Sep 24; that was yesterday.", "now", 72));
    });
  });

  describe("the owner's own plan", () => {
    const reminder = (dueAt: Date) => ({ openReminders: [{ id: "r", reason: "Call Priya about the round", dueAt }] });
    const promise = (dueAt: Date | null) => ({ openFollowUps: [{ id: "f", description: "Send the diligence list", dueAt }] });
    const silenced: Partial<DealSnapshot>[] = [
      { stage: "met", stageSince: daysAgo(14) },
      { stage: "diligence", stageSince: daysAgo(21) },
      { stage: "tracking", revisitOn: "2026-09-24" },
    ];

    it("a reminder or promise dated today or later silences Met, Diligence and Tracking", () => {
      for (const d of silenced) {
        expect(of(d)).toHaveLength(1);
        expect(of(d, reminder(daysAgo(-5)))).toStrictEqual([]);
        expect(of(d, reminder(daysAgo(0)))).toStrictEqual([]);
        expect(of(d, promise(daysAgo(-2)))).toStrictEqual([]);
      }
    });

    it("a past-due reminder or an undated promise is not a plan", () => {
      for (const d of silenced) {
        expect(of(d, reminder(daysAgo(1)))).toStrictEqual(of(d));
        expect(of(d, promise(null))).toStrictEqual(of(d));
      }
    });

    it("nor is a date more than a month out: that says nothing about this deal", () => {
      for (const d of silenced) {
        expect(of(d, reminder(daysAgo(-30)))).toStrictEqual([]);
        expect(of(d, reminder(daysAgo(-31)))).toStrictEqual(of(d));
        expect(of(d, promise(daysAgo(-31)))).toStrictEqual(of(d));
      }
    });

    it("does not silence a deal that is waiting on the owner or the founder", () => {
      const loud: Partial<DealSnapshot>[] = [
        { stage: "new", stageSince: daysAgo(2), sourceName: "Paul" },
        { stage: "partner_meeting", stageSince: daysAgo(3) },
        { stage: "term_sheet", stageSince: daysAgo(2) },
        { stage: "passed", stageSince: daysAgo(3) },
      ];
      for (const d of loud) {
        expect(of(d)).toHaveLength(1);
        expect(of(d, reminder(daysAgo(-5)))).toStrictEqual(of(d));
      }
    });
  });

  it("proposes nothing until the deal-flow tools are unlocked, or for someone who leads no deal", () => {
    const priya = contact({ deal: deal({ stage: "term_sheet", stageSince: daysAgo(4) }) });
    expect(dealSteps(priya, NOW, "UTC", featuresAt(2))).toStrictEqual([]);
    expect(dealSteps(priya, NOW, "UTC", featuresAt(3))).toHaveLength(1);
    expect(dealSteps(contact(), NOW, "UTC", all)).toStrictEqual([]);
    expect(dealSteps(contact({ deal: null }), NOW, "UTC", all)).toStrictEqual([]);
  });
});

describe("closing the loop with whoever sent a deal (spec 0007 section 3, VC-4)", () => {
  const sent = (over: Partial<SourcedDeal> = {}): SourcedDeal => ({ ...CO, stage: "met", stageSince: daysAgo(3), ...over });
  const paul = (sourced: SourcedDeal[], over: Partial<ContactSnapshot> = {}) => contact({ id: "p2", name: "Paul", roles: ["deal_source"], sourced, ...over });
  const loop = (c: ContactSnapshot, tz = "UTC", now = NOW) => sourceLoopSteps(c, now, tz, all);
  const owed = (title: string, why: string, urgency: NextStep["urgency"], score: number, co = CO) => [{ kind: "source_loop", title, why, urgency, score, ...co }];
  const going = (stage: string, ago: string) => owed("Tell Paul how it's going with Halcyon", `Halcyon, which they sent you, moved to ${stage} ${ago}.`, "soon", 62);

  it("an investment is a thank-you, now", () => {
    expect(loop(paul([sent({ stage: "won" })]))).toStrictEqual(owed("Thank Paul: Halcyon became an investment", "You invested in Halcyon, which Paul sent you.", "now", 80));
  });

  it("a deal that moved says where it stands, by the stage's name", () => {
    const labels: [DealStage, string][] = [["met", "Met"], ["diligence", "Diligence"], ["partner_meeting", "Partner meeting"], ["term_sheet", "Term sheet"]];
    for (const [stage, label] of labels) expect(loop(paul([sent({ stage })]))).toStrictEqual(going(label, "3 days ago"));
    expect(loop(paul([sent({ stageSince: daysAgo(0) })]))).toStrictEqual(going("Met", "today"));
    expect(loop(paul([sent({ stageSince: daysAgo(1) })]))).toStrictEqual(going("Met", "yesterday"));
  });

  it("a deal that ended says so: a pass with what you're looking for, a loss with how it ended", () => {
    const ended = "Halcyon, which they sent you, ended 3 days ago.";
    expect(loop(paul([sent({ stage: "passed" })]))).toStrictEqual(owed("Tell Paul you passed on Halcyon, and what you're looking for", ended, "soon", 62));
    expect(loop(paul([sent({ stage: "lost" })]))).toStrictEqual(owed("Tell Paul how Halcyon ended", ended, "soon", 62));
  });

  it("a deal parked for later is word owed too: too early, and when the owner will look again", () => {
    const parked = owed("Tell Paul it's too early for Halcyon, and when you'll look again", "You parked Halcyon, which they sent you, 3 days ago.", "soon", 62);
    expect(loop(paul([sent({ stage: "tracking" })]))).toStrictEqual(parked);
    // Heard since it was parked: nothing more is owed.
    expect(loop(paul([sent({ stage: "tracking" })], { lastNonIntroContactAt: daysAgo(1) }))).toStrictEqual([]);
  });

  it("nothing is owed for a deal still at New or one with no clock", () => {
    expect(loop(paul([sent({ stage: "new" })]))).toStrictEqual([]);
    expect(loop(paul([sent({ stageSince: null })]))).toStrictEqual([]);
    expect(loop(paul([]))).toStrictEqual([]);
    expect(loop(contact())).toStrictEqual([]);
  });

  it("is owed for 30 days after the move", () => {
    expect(loop(paul([sent({ stageSince: daysAgo(30) })]))).toStrictEqual(going("Met", "30 days ago"));
    expect(loop(paul([sent({ stageSince: daysAgo(31) })]))).toStrictEqual([]);
  });

  it("until something is logged with them on or after the day it moved", () => {
    expect(loop(paul([sent()], { lastNonIntroContactAt: daysAgo(4) }))).toStrictEqual(going("Met", "3 days ago"));
    // Earlier the same day still counts: the move is dated to the day.
    expect(loop(paul([sent()], { lastNonIntroContactAt: new Date(daysAgo(3).getTime() - 6 * 3_600_000) }))).toStrictEqual([]);
    expect(loop(paul([sent()], { lastNonIntroContactAt: daysAgo(1) }))).toStrictEqual([]);
  });

  it("another intro from them is not hearing back", () => {
    const introSince = paul([sent()], { lastContactAt: daysAgo(1), lastNonIntroContactAt: daysAgo(10) });
    expect(loop(introSince)).toStrictEqual(going("Met", "3 days ago"));
  });

  it("with several deals sent, an investment leads, else the most recent move", () => {
    const corvid = { companyId: "co2", company: "Corvid" };
    const tern = { companyId: "co3", company: "Tern" };
    const invested = [sent({ ...corvid, stage: "met", stageSince: daysAgo(1) }), sent({ stage: "won", stageSince: daysAgo(20) }), sent({ ...tern, stage: "passed", stageSince: daysAgo(2) })];
    expect(loop(paul(invested))).toStrictEqual(owed("Thank Paul: Halcyon became an investment", "You invested in Halcyon, which Paul sent you.", "now", 80));
    const moves = [sent({ stage: "passed", stageSince: daysAgo(9) }), sent({ ...corvid, stage: "diligence", stageSince: daysAgo(2) }), sent({ ...tern, stage: "met", stageSince: daysAgo(5) })];
    expect(loop(paul(moves))).toStrictEqual(owed("Tell Paul how it's going with Corvid", "Corvid, which they sent you, moved to Diligence 2 days ago.", "soon", 62, corvid));
    // Two investments: the more recent one.
    const both = [sent({ stage: "won", stageSince: daysAgo(12) }), sent({ ...corvid, stage: "won", stageSince: daysAgo(4) })];
    expect(loop(paul(both))).toStrictEqual(owed("Thank Paul: Corvid became an investment", "You invested in Corvid, which Paul sent you.", "now", 80, corvid));
  });

  it("only deals they have not heard about count: one step, for what is still owed", () => {
    // Thanked for the investment 10 days ago; Corvid moved since.
    const corvid = { companyId: "co2", company: "Corvid" };
    const thanked = paul([sent({ stage: "won", stageSince: daysAgo(20) }), sent({ ...corvid, stage: "met", stageSince: daysAgo(5) })], { lastNonIntroContactAt: daysAgo(10) });
    expect(loop(thanked)).toStrictEqual(owed("Tell Paul how it's going with Corvid", "Corvid, which they sent you, moved to Met 5 days ago.", "soon", 62, corvid));
    expect(loop({ ...thanked, lastNonIntroContactAt: daysAgo(2) })).toStrictEqual([]);
  });

  it("counts the day of the move in the owner's timezone", () => {
    // Moved at 23:30 on Sep 23 in New York (Sep 24 in UTC); they spoke at 16:00 on Sep 23 there.
    const spoke = paul([sent({ stageSince: at("2026-09-24T03:30:00Z") })], { lastNonIntroContactAt: at("2026-09-23T20:00:00Z") });
    expect(loop(spoke, NY)).toStrictEqual([]);
    expect(loop(spoke, "UTC")).toStrictEqual(going("Met", "today"));
  });

  it("proposes nothing until the deal-flow tools are unlocked", () => {
    expect(sourceLoopSteps(paul([sent({ stage: "won" })]), NOW, "UTC", featuresAt(2))).toStrictEqual([]);
    expect(sourceLoopSteps(paul([sent({ stage: "won" })]), NOW, "UTC", featuresAt(3))).toHaveLength(1);
  });
});
