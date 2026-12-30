import { describe, expect, it } from "vitest";
import type { DealSnapshot } from "@/domain/deal-steps";
import { calendarDaysBetween, nextSteps, topSteps, type ContactSnapshot } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";
import { shortName } from "@/server/queries/next-steps";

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

const steps = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => nextSteps(c, now, f, tz);
const top = (c: ContactSnapshot, f = all, tz = "UTC", now = NOW) => steps(c, f, tz, now)[0];
const kinds = (c: ContactSnapshot, f = all) => steps(c, f).map((s) => s.kind);

describe("next-step decision model (spec 0004)", () => {
  describe("ranking", () => {
    it("NS-1: an overdue promise outranks everything, even a much older reminder", () => {
      const c = contact({
        health: "cold",
        lastContactAt: daysAgo(60),
        roles: ["prospective_lp"],
        lpStage: "first_meeting",
        openFollowUps: [{ id: "f1", description: "send the Fund I deck", dueAt: daysAgo(1) }],
        openReminders: [{ id: "r1", reason: "Ask about re-up", dueAt: daysAgo(30) }],
        pendingDrafts: 1,
        introducedBy: { name: "Leo", at: daysAgo(2) },
      });
      const s = steps(c);
      expect(s[0]).toMatchObject({ kind: "keep_promise", title: "Send the Fund I deck", followUpId: "f1", urgency: "now" });
      expect(s[0].why).toBe("You promised this; it was due yesterday.");
      expect(s.map((x) => x.kind).slice(0, 4)).toEqual(["keep_promise", "reminder", "meet_intro", "send_draft"]);
    });

    it("a specific reason to get in touch stands in for a generic 'Reach out', and a thank-you leads a cold introducer", () => {
      const sam = contact({ name: "Sam", health: "cold", lastContactAt: daysAgo(40), introsGiven: [{ toName: "Alex", at: daysAgo(40), metAt: daysAgo(30) }] });
      expect(kinds(sam)).toEqual(["close_intro_loop"]);
      expect(top(sam).urgency).toBe("now");
      const leo = { ...sam, name: "Leo", roles: ["deal_source" as const] };
      expect(kinds(leo)).toEqual(["close_intro_loop", "reach_out"]);
      const undated = contact({ health: "cold", lastContactAt: daysAgo(40), openFollowUps: [{ id: "f", description: "Send the memo", dueAt: null }] });
      expect(top(undated)).toMatchObject({ kind: "open_promise", title: "Send the memo", urgency: "now" });
      expect(kinds(undated)).not.toContain("reach_out");
    });

    it("stands in whether or not the specific reason already outscores 'Reach out'", () => {
      const intro = [{ toName: "Alex", at: daysAgo(25), metAt: daysAgo(20) }];
      expect(kinds(contact({ name: "Sam", health: "due", lastContactAt: daysAgo(25), introsGiven: intro }))).toEqual(["close_intro_loop"]);
      const memo = (dueAt: Date) => [{ id: "f", description: "Send memo", dueAt }];
      expect(kinds(contact({ health: "due", lastContactAt: daysAgo(25), openFollowUps: memo(daysAgo(-1)) }))).toEqual(["promise_soon"]);
      expect(kinds(contact({ health: "cold", lastContactAt: daysAgo(40), openFollowUps: memo(daysAgo(-1)) }))).toEqual(["promise_soon"]);
      expect(kinds(contact({ health: "cold", lastContactAt: daysAgo(40), openFollowUps: memo(daysAgo(2)) }))).toEqual(["keep_promise"]);
      // A promise that already outscores a cold contact's "Reach out" is still at least as urgent as it.
      expect(top(contact({ health: "cold", lastContactAt: daysAgo(33), openFollowUps: memo(daysAgo(-1)) }))).toMatchObject({ kind: "promise_soon", score: 65, urgency: "now" });
      expect(top(contact({ health: "due", lastContactAt: daysAgo(25), openFollowUps: memo(daysAgo(-1)) }))).toMatchObject({ kind: "promise_soon", urgency: "soon" });
    });

    it("never shows the same action twice, keeping the promise's one-tap action", () => {
      const deck = "Send the deck and offer data room access";
      const lp = contact({ health: "warm", lastContactAt: daysAgo(12), roles: ["prospective_lp"], lpStage: "first_meeting", openFollowUps: [{ id: "f", description: `${deck.toLowerCase()} `, dueAt: daysAgo(-3) }] });
      const same = steps(lp).filter((s) => s.title.trim().toLowerCase() === deck.toLowerCase());
      expect(same).toHaveLength(1);
      expect(same[0]).toMatchObject({ kind: "promise_soon", followUpId: "f", score: 70 });
      const notes = "Compare notes on a deal you're looking at";
      const coInvestor = contact({ health: "cold", lastContactAt: daysAgo(40), roles: ["co_investor"], openFollowUps: [{ id: "g", description: notes, dueAt: daysAgo(-3) }] });
      expect(steps(coInvestor)).toEqual([expect.objectContaining({ title: notes, followUpId: "g", urgency: "now" })]);
    });

    it("'nothing needed' only stands alone", () => {
      const shortCadence = contact({ health: "due", cadenceDays: 7, lastContactAt: daysAgo(9), roles: ["prospective_lp"], lpStage: "first_meeting" });
      expect(steps(shortCadence)).toHaveLength(1);
      expect(top(shortCadence)).toMatchObject({ kind: "advance_lp", urgency: "now", nextStage: "data_room" });
      expect(kinds(contact({ openFollowUps: [{ id: "a", description: "Overdue", dueAt: daysAgo(2) }] }))).toEqual(["keep_promise"]);
    });
  });

  describe("calendar days in the owner's timezone", () => {
    // Promises are saved at noon local, reminders at 9:00 local.
    const at = (iso: string) => new Date(iso);

    it("a promise due yesterday is overdue the next morning; one due tomorrow says tomorrow", () => {
      const morning = at("2026-09-24T13:30:00Z"); // 09:30 in New York
      const due = (iso: string) => contact({ openFollowUps: [{ id: "f", description: "Send the deck", dueAt: at(iso) }] });
      expect(top(due("2026-09-23T16:00:00Z"), all, NY, morning)).toMatchObject({ kind: "keep_promise", urgency: "now", score: 101, why: "You promised this; it was due yesterday." });
      expect(top(due("2026-09-24T16:00:00Z"), all, NY, at("2026-09-24T19:00:00Z"))).toMatchObject({ kind: "keep_promise", score: 97, why: "You promised this; it's due today." });
      expect(top(due("2026-09-25T16:00:00Z"), all, NY, at("2026-09-24T19:00:00Z"))).toMatchObject({ kind: "promise_soon", score: 65, why: "You promised this; it's due tomorrow." });
      expect(top(due("2026-09-28T16:00:00Z"), all, NY, morning)).toMatchObject({ kind: "promise_soon", score: 45, why: "You promised this; it's due in 4 days." });
    });

    it("counts days across midnight in the owner's zone, not UTC", () => {
      expect(calendarDaysBetween(at("2026-09-24T03:30:00Z"), at("2026-09-24T13:00:00Z"), NY)).toBe(1); // 23:30 → 09:00 next day
      expect(calendarDaysBetween(at("2026-09-24T03:30:00Z"), at("2026-09-24T13:00:00Z"), "UTC")).toBe(0);
      const yesterday = contact({ health: "fresh", lastContactAt: at("2026-09-24T03:30:00Z") });
      expect(top(yesterday, all, NY, at("2026-09-24T13:00:00Z")).why).toMatch(/^You were in touch yesterday;/);
    });

    it("when the next touch falls due by the calendar, says so instead of 'nothing needed'", () => {
      const s = top(contact({ health: "warm", cadenceDays: 21, lastContactAt: new Date(NOW.getTime() - 21.4 * 86_400_000) }));
      expect(s).toMatchObject({ kind: "reach_out", urgency: "soon", why: "You aim for every 21 days, and that's today." });
      // Still warm by 24-hour periods (21 days 23.5 hours), but due yesterday by the calendar.
      const lateEvening = top(contact({ health: "warm", cadenceDays: 21, lastContactAt: at("2026-09-02T23:00:00Z") }), all, "UTC", at("2026-09-24T22:30:00Z"));
      expect(lateEvening).toMatchObject({ kind: "reach_out", why: "You aim for every 21 days, and that was yesterday." });
    });

    it("the next-touch date is a calendar date, across daylight-saving changes too", () => {
      // Spring forward (Mar 8): Mar 1 23:30 EST + 21 days is due Mar 22, which is today.
      const spring = top(contact({ health: "warm", cadenceDays: 21, lastContactAt: at("2026-03-02T04:30:00Z") }), all, NY, at("2026-03-22T16:00:00Z"));
      expect(spring).toMatchObject({ kind: "reach_out", why: "You aim for every 21 days, and that's today." });
      // Fall back (Nov 1): Oct 20 00:30 EDT + 21 days is due Nov 10, not Nov 9.
      const fall = top(contact({ health: "warm", cadenceDays: 21, lastContactAt: at("2026-10-20T04:30:00Z") }), all, NY, at("2026-11-09T17:00:00Z"));
      expect(fall).toMatchObject({ kind: "all_good", dueOn: "2026-11-10", why: "You were in touch 20 days ago; next touch around Nov 10." });
    });
  });

  describe("the raise", () => {
    it("NS-2: an LP at First meeting untouched for 12 days gets the stage step, the stage and the next milestone", () => {
      const s = top(contact({ health: "warm", lastContactAt: daysAgo(12), roles: ["prospective_lp"], lpStage: "first_meeting" }));
      expect(s).toMatchObject({ kind: "advance_lp", title: "Send the deck and offer data room access", nextStage: "data_room", urgency: "soon", score: 70 });
      expect(s.why).toBe("In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.");
    });

    it("a recently touched LP gets one low-key 'next in the raise'", () => {
      expect(steps(contact({ health: "fresh", lastContactAt: daysAgo(4), roles: ["prospective_lp"], lpStage: "data_room" }))).toEqual([
        expect.objectContaining({ kind: "raise_next", title: "Answer diligence questions and ask where they land", urgency: "later", nextStage: "soft_commit" }),
      ]);
    });

    it("Fund I LPs re-upping for Fund II are in the raise too", () => {
      expect(top(contact({ health: "warm", lastContactAt: daysAgo(20), cadenceDays: 45, roles: ["committed_lp"], lpStage: "data_room" }))).toMatchObject({
        kind: "advance_lp",
        title: "Answer diligence questions and ask where they land",
      });
    });

    it("a cold LP is re-engaged rather than told to resend the deck", () => {
      expect(top(contact({ health: "cold", lastContactAt: daysAgo(200), roles: ["prospective_lp"], lpStage: "first_meeting" }))).toMatchObject({
        kind: "advance_lp",
        title: "Re-engage: share a fund update and ask if it's still a fit",
        why: "In your raise at First meeting, but it's been about 7 months.",
        urgency: "now",
      });
    });

    it("an LP added with nothing logged is 'soon', not a red 'now'", () => {
      expect(top(contact({ health: "never", lastContactAt: null, roles: ["prospective_lp"], lpStage: "identified" }))).toMatchObject({ kind: "advance_lp", urgency: "soon", score: 60 });
    });

    it("family and friends in the raise aren't told to find a warm intro to themselves", () => {
      expect(top(contact({ name: "Dad", health: "never", lastContactAt: null, roles: ["family", "prospective_lp"], lpStage: "identified" })).title).toBe(
        "Tell them about the fund and ask if they'd like to hear more",
      );
    });
  });

  describe("intros", () => {
    it("NS-3: a fresh intro beats a first contact, and fresher intros rank higher", () => {
      const fresh = contact({ health: "never", lastContactAt: null, roles: ["founder"], introducedBy: { name: "Leo", at: daysAgo(1) } });
      expect(kinds(fresh)).toEqual(["meet_intro"]);
      expect(top(fresh)).toMatchObject({ title: "Follow up on Leo's intro", why: "Leo introduced you yesterday and you haven't connected yet." });
      const stale = { ...fresh, introducedBy: { name: "Leo", at: daysAgo(30) } };
      expect(top(stale)).toMatchObject({ title: "Follow up on Leo's intro, and own the delay" });
      expect(top(stale).score).toBeLessThan(top(fresh).score);
    });

    it("an intro to an Identified LP says to reply and book the meeting, not to find a warm intro", () => {
      const tim = contact({ name: "Tim", health: "never", lastContactAt: null, roles: ["prospective_lp"], lpStage: "identified", introducedBy: { name: "Helen", at: daysAgo(4) } });
      expect(steps(tim)).toEqual([expect.objectContaining({ kind: "meet_intro", title: "Reply to Helen's intro and book a first meeting", nextStage: "intro_made" })]);
    });

    it("a re-intro to someone you knew says 'since', and an intro logged after you'd met is no intro to follow up", () => {
      const quinn = contact({ name: "Quinn", health: "cold", lastContactAt: daysAgo(100), introducedBy: { name: "Leo", at: daysAgo(5) } });
      expect(top(quinn).why).toBe("Leo introduced you 5 days ago; you haven't been in touch since.");
      const metFirst = contact({ health: "warm", lastContactAt: daysAgo(7), introducedBy: { name: "Sam", at: daysAgo(5) } });
      expect(kinds(metFirst)).toEqual(["all_good"]);
    });

    it("closes the loop with the introducer, and the introducer's next intro doesn't count as reporting back", () => {
      const leo = contact({
        name: "Leo",
        health: "fresh",
        lastContactAt: daysAgo(2), // Leo's next intro, two days ago
        lastNonIntroContactAt: null,
        introsGiven: [{ toName: "Dana", at: daysAgo(10), metAt: daysAgo(5) }],
      });
      expect(top(leo)).toMatchObject({ kind: "close_intro_loop", title: "Thank Leo and say how it went with Dana" });
      expect(kinds({ ...leo, lastNonIntroContactAt: daysAgo(1) })).toEqual(["all_good"]);
      expect(kinds({ ...leo, introsGiven: [{ toName: "Dana", at: daysAgo(10), metAt: null }] })).toEqual(["all_good"]);
    });
  });

  describe("wording", () => {
    it("NS-4: at level 1 the wording is plain, though saved promises, reminders, drafts and intros still count", () => {
      const rich = contact({
        health: "cold",
        lastContactAt: daysAgo(40),
        roles: ["prospective_lp"],
        lpStage: "first_meeting",
        openFollowUps: [{ id: "f1", description: "Send deck", dueAt: daysAgo(3) }],
        openReminders: [{ id: "r1", reason: "Birthday", dueAt: daysAgo(1) }],
        pendingDrafts: 2,
        introducedBy: { name: "Leo", at: daysAgo(3) },
      });
      expect(kinds(rich, level1)).toEqual(["keep_promise", "reminder", "meet_intro", "send_draft"]);
      expect(top(contact({ health: "cold", lastContactAt: daysAgo(40), roles: ["prospective_lp"], lpStage: "first_meeting" }), level1)).toMatchObject({
        kind: "reach_out",
        title: "Reach out",
        generic: true,
        why: "It's been 40 days; you aim for every 21 days.",
      });
    });

    it("nothing logged isn't 'never met': plain at level 1, and family, friends and mentors aren't introduced to themselves", () => {
      const mom = contact({ name: "Mom", health: "never", lastContactAt: null, roles: ["family"] });
      expect(top(mom, level1)).toMatchObject({ kind: "first_contact", title: "Get in touch", why: "Nothing logged with Mom yet.", generic: true });
      expect(top(mom).title).toBe("Call or make plans");
      expect(top({ ...mom, roles: ["mentor"] }).title).toBe("Send an update and ask for advice");
      expect(top({ ...mom, roles: ["founder"] }).title).toBe("Learn what they're building");
      expect(top({ ...mom, roles: ["prospective_lp"], lpStage: "passed" }).title).toBe("Send a light update and ask who else might be a fit");
    });

    it("first contact goes by the most fund-relevant role; a friend in the raise just hears about the fund", () => {
      const never = { health: "never" as const, lastContactAt: null };
      expect(top(contact({ ...never, roles: ["friend", "co_investor"] })).title).toBe("Compare theses over a call");
      expect(top(contact({ ...never, roles: ["friend", "founder"] })).title).toBe("Learn what they're building");
      expect(top(contact({ ...never, roles: ["friend", "prospective_lp"] })).title).toBe("Tell them about the fund and ask if they'd like to hear more");
      expect(top(contact({ ...never, roles: ["prospective_lp"] })).title).toBe("Introduce yourself and the fund");
    });

    it("NS-5: fresh and warm contacts need nothing yet, and say when the next touch is due", () => {
      const s = top(contact({ health: "warm", lastContactAt: daysAgo(15), cadenceDays: 21 }));
      expect(s).toMatchObject({ kind: "all_good", title: "Nothing needed right now", urgency: "later", why: "You were in touch 15 days ago; next touch around Sep 30." });
    });

    it("words reach-outs by the most fund-relevant role and rates deal sources", () => {
      const due = { health: "cold" as const, lastContactAt: daysAgo(70) };
      expect(top(contact({ ...due, roles: ["friend", "co_investor"] })).title).toBe("Compare notes on a deal you're looking at");
      expect(top(contact({ ...due, roles: ["committed_lp"], lpStage: "committed" })).title).toBe("Share a portfolio update");
      expect(top(contact({ ...due, roles: ["deal_source"], dealSourceQuality: "low" })).title).toBe("Light check-in: ask what they're seeing");
      expect(top(contact({ ...due, roles: ["deal_source"] })).title).toBe("Ask what they're seeing, then rate them as a source");
      const high = top(contact({ ...due, roles: ["deal_source"], dealSourceQuality: "high" }));
      const low = top(contact({ ...due, roles: ["deal_source"], dealSourceQuality: "low" }));
      expect(high.score - low.score).toBe(15);
      expect(top(contact({ ...due, roles: ["other"] }))).toMatchObject({ title: "Reach out", generic: true });
    });

    it("reads naturally: cadences, long gaps, plural drafts, capitalised promises", () => {
      expect(top(contact({ health: "cold", cadenceDays: 1, lastContactAt: daysAgo(3) })).why).toBe("It's been 3 days; you aim for every day.");
      expect(top(contact({ health: "cold", cadenceDays: 14, lastContactAt: daysAgo(400) })).why).toBe("It's been over a year; you aim for every 2 weeks.");
      expect(top(contact({ pendingDrafts: 2 }))).toMatchObject({ title: "Send the 2 drafts that are waiting", why: "Your assistant wrote them. Send them yourself, then tell your assistant." });
      expect(top(contact({ openReminders: [{ id: "r", reason: "dana's birthday", dueAt: daysAgo(0) }] }))).toMatchObject({ title: "Dana's birthday", why: "Your reminder for today." });
      const promise = (description: string) => top(contact({ openFollowUps: [{ id: "f", description, dueAt: daysAgo(1) }] })).title;
      expect(promise("iMessage Dana the deck")).toBe("iMessage Dana the deck");
      expect(promise("eBay intro for Sam")).toBe("eBay intro for Sam");
      expect(promise("x")).toBe("X");
    });

    it("asks for a cadence when there is none, and ignores reminders not yet due", () => {
      const none = contact({ health: "no_cadence", cadenceDays: null, openReminders: [{ id: "r", reason: "Later", dueAt: daysAgo(-2) }] });
      expect(steps(none)).toEqual([expect.objectContaining({ kind: "set_cadence", why: "Pick how often, and they'll come up on This week when it's time." })]);
    });
  });

  describe("deals (spec 0007)", () => {
    const CO = { companyId: "co1", company: "Halcyon" };
    const deal = (over: Partial<DealSnapshot> = {}): DealSnapshot => ({ ...CO, stage: "diligence", stageSince: daysAgo(10), revisitOn: null, sourceName: null, lastContactAt: daysAgo(8), lastMeetingAt: daysAgo(8), ...over });
    const cold = { health: "cold" as const, lastContactAt: daysAgo(40) };
    const diligence = { kind: "deal", title: "Move Halcyon's diligence forward", why: "In diligence for 10 days; last conversation 8 days ago.", score: 70, ...CO };

    it("a deal step takes the place of a generic reach-out and is at least as urgent as it was", () => {
      expect(steps(contact(cold))).toEqual([expect.objectContaining({ kind: "reach_out", generic: true, urgency: "now", score: 59 })]);
      expect(steps(contact({ ...cold, deal: deal() }))).toStrictEqual([{ ...diligence, urgency: "now" }]);
      expect(steps(contact({ health: "due", lastContactAt: daysAgo(25), deal: deal() }))).toStrictEqual([{ ...diligence, urgency: "soon" }]);
      // One that scores below the reach-out is lifted past it, as a promise is.
      const followUp = steps(contact({ ...cold, deal: deal({ stage: "met", stageSince: daysAgo(3), lastContactAt: daysAgo(3), lastMeetingAt: daysAgo(3) }) }));
      expect(followUp).toStrictEqual([{ kind: "deal", title: "Send Halcyon a follow-up and decide the next step", why: "You spoke 3 days ago.", urgency: "now", score: 60, ...CO }]);
    });

    it("a reach-out with wording of its own stays beside the deal step", () => {
      const s = steps(contact({ ...cold, roles: ["founder"], deal: deal() }));
      expect(s.map((x) => [x.kind, x.title, x.urgency, x.score])).toEqual([
        ["deal", "Move Halcyon's diligence forward", "soon", 70],
        ["reach_out", "Ask how it's going and offer one way to help", "now", 59],
      ]);
    });

    it("an overdue promise still leads a deal step", () => {
      const s = steps(contact({ ...cold, deal: deal(), openFollowUps: [{ id: "f", description: "send the data room link", dueAt: daysAgo(1) }] }));
      expect(s.map((x) => [x.kind, x.urgency, x.score])).toEqual([["keep_promise", "now", 101], ["deal", "soon", 70]]);
    });

    it("the one-tap move carries the company and the stage it aims for", () => {
      const moved = top(contact({ health: "fresh", lastContactAt: daysAgo(2), deal: deal({ stage: "new", stageSince: daysAgo(5), lastContactAt: daysAgo(2), lastMeetingAt: daysAgo(2) }) }));
      expect(moved).toStrictEqual({ kind: "deal", title: "Move Halcyon to Met", why: "You spoke 2 days ago, but the deal still says New.", urgency: "soon", score: 64, dealStageTo: "met", ...CO });
    });

    it("when the deal proposes nothing, the person's ordinary rules apply: a tracked founder is kept warm by their schedule", () => {
      const tracked = contact({ ...cold, roles: ["founder"], deal: deal({ stage: "tracking", revisitOn: "2026-12-01" }) });
      expect(steps(tracked)).toStrictEqual([{ kind: "reach_out", title: "Ask how it's going and offer one way to help", why: "It's been 40 days; you aim for every 21 days.", urgency: "now", score: 59, generic: false }]);
      expect(steps(tracked)).toStrictEqual(steps({ ...tracked, deal: null }));
      // A week before the day, the deal speaks again, beside the schedule's step.
      expect(kinds({ ...tracked, deal: deal({ stage: "tracking", revisitOn: "2026-09-30" }) })).toEqual(["deal", "reach_out"]);
    });

    it("a new deal's step is the first contact with its founder: one step, in the deal's words", () => {
      const never: Partial<ContactSnapshot> = { health: "never", lastContactAt: null, roles: ["founder"] };
      const quiet = { lastContactAt: null, lastMeetingAt: null };
      const sent = contact({ ...never, deal: deal({ stage: "new", stageSince: daysAgo(1), sourceName: "Paul", ...quiet }) });
      expect(steps(sent).map((x) => [x.kind, x.title, x.score])).toEqual([["deal", "Take Paul's intro to Halcyon", 84]]);
      // With nobody vouching, it keeps the rank a first contact has (60), not the table's 58.
      const cold = contact({ ...never, deal: deal({ stage: "new", stageSince: daysAgo(1), ...quiet }) });
      expect(steps(cold).map((x) => [x.kind, x.title, x.urgency, x.score])).toEqual([["deal", "Reach out to Halcyon", "soon", 60]]);
    });

    it("answering the intro and taking the deal are one act, shown at the intro's rank", () => {
      const introduced = contact({
        health: "never",
        lastContactAt: null,
        roles: ["founder"],
        introducedBy: { name: "Paul", at: daysAgo(2) },
        deal: deal({ stage: "new", stageSince: daysAgo(2), sourceName: "Paul", lastContactAt: null, lastMeetingAt: null }),
      });
      expect(steps(introduced).map((x) => [x.kind, x.title, x.urgency, x.score])).toEqual([["deal", "Take Paul's intro to Halcyon", "now", 91]]);
      // Without the deal-flow tools the intro's own step is all there is.
      expect(kinds(introduced, featuresAt(2, false))).toEqual(["meet_intro"]);
    });

    it("later in a deal, a founder not yet logged gets the deal's step and no first contact", () => {
      // The calls so far were with a colleague: the table's own urgency stands.
      const lead = contact({ health: "never", lastContactAt: null, roles: ["founder"], deal: deal({ stage: "met", stageSince: daysAgo(3), lastContactAt: daysAgo(3), lastMeetingAt: daysAgo(3) }) });
      expect(steps(lead).map((x) => [x.kind, x.urgency, x.score])).toEqual([["deal", "later", 30]]);
    });

    it("an LP's intro keeps its own step beside a deal's: it moves their stage", () => {
      const both = contact({
        health: "never",
        lastContactAt: null,
        roles: ["founder", "prospective_lp"],
        lpStage: "identified",
        introducedBy: { name: "Helen", at: daysAgo(4) },
        deal: deal({ stage: "new", stageSince: daysAgo(4), sourceName: "Helen", lastContactAt: null, lastMeetingAt: null }),
      });
      expect(kinds(both)).toEqual(["meet_intro", "deal"]);
    });

    it("word back to whoever sent a deal stands in for a generic reach-out, and leads a cold source as a thank-you does", () => {
      const sourced = [{ ...CO, stage: "met" as const, stageSince: daysAgo(3) }];
      const loop = { kind: "source_loop", title: "Tell Paul how it's going with Halcyon", why: "Halcyon, which they sent you, moved to Met 3 days ago.", ...CO };
      expect(steps(contact({ name: "Paul", ...cold, sourced }))).toStrictEqual([{ ...loop, urgency: "now", score: 62 }]);
      const rated = contact({ name: "Paul", health: "cold", lastContactAt: daysAgo(70), lastNonIntroContactAt: daysAgo(70), roles: ["deal_source"], dealSourceQuality: "high", sourced });
      expect(steps(rated).map((x) => [x.kind, x.title, x.urgency, x.score])).toEqual([
        ["source_loop", "Tell Paul how it's going with Halcyon", "now", 76],
        ["reach_out", "Ask what they're seeing", "now", 75],
      ]);
      // Once a conversation with them is logged, it stops (VC-4).
      expect(kinds({ ...rated, health: "fresh", lastContactAt: daysAgo(1), lastNonIntroContactAt: daysAgo(1) })).toEqual(["all_good"]);
    });

    it("deal and source steps count days in the owner's timezone, as every other step does", () => {
      // Moved to Met at 23:30 on Sep 16 in New York (Sep 17 in UTC); it is now 09:00 on Sep 23 there.
      const moved = new Date("2026-09-17T03:30:00Z");
      const morning = new Date("2026-09-23T13:00:00Z");
      const lead = contact({ health: "fresh", lastContactAt: moved, deal: deal({ stage: "met", stageSince: moved, lastContactAt: moved, lastMeetingAt: moved }) });
      expect(top(lead, all, NY, morning)).toMatchObject({ kind: "deal", why: "It's been 7 days since you last spoke.", urgency: "soon", score: 68 });
      expect(top(lead, all, "UTC", morning)).toMatchObject({ kind: "deal", why: "You spoke 6 days ago.", urgency: "later", score: 30 });
      // Paul was told at 16:00 on Sep 16 in New York: the day it moved there, the day before in UTC.
      const paul = contact({ name: "Paul", health: "fresh", lastContactAt: new Date("2026-09-16T20:00:00Z"), lastNonIntroContactAt: new Date("2026-09-16T20:00:00Z"), sourced: [{ ...CO, stage: "met", stageSince: moved }] });
      expect(steps(paul, all, NY, morning).map((s) => s.kind)).toEqual(["all_good"]);
      expect(steps(paul, all, "UTC", morning)).toEqual([expect.objectContaining({ kind: "source_loop", why: "Halcyon, which they sent you, moved to Met 6 days ago." })]);
    });

    it("deal and source steps wait for the deal-flow tools; the data changes nothing before then", () => {
      const lead = contact({ ...cold, deal: deal(), sourced: [{ ...CO, stage: "won", stageSince: daysAgo(3) }] });
      expect(kinds(lead, featuresAt(3))).toEqual(["source_loop", "deal"]);
      expect(steps(lead, featuresAt(2))).toStrictEqual(steps(contact(cold), featuresAt(2)));
      expect(steps(lead, level1)).toStrictEqual(steps(contact(cold), level1));
    });
  });

  describe("wording for operators and corporates (spec 0007)", () => {
    const due = { health: "cold" as const, lastContactAt: daysAgo(70) };
    const never = { health: "never" as const, lastContactAt: null };

    it("words the reach-out and the first contact for the job each does", () => {
      expect(top(contact({ ...due, roles: ["operator"] }))).toMatchObject({ kind: "reach_out", title: "Ask what they're working on and who's great", generic: false });
      expect(top(contact({ ...due, roles: ["corporate"] }))).toMatchObject({ kind: "reach_out", title: "Ask what they're buying and building", generic: false });
      expect(top(contact({ ...never, roles: ["operator"] }))).toMatchObject({ kind: "first_contact", title: "Learn what they do best and what they'd want next", generic: false });
      expect(top(contact({ ...never, roles: ["corporate"] }))).toMatchObject({ kind: "first_contact", title: "Learn what they need from startups", generic: false });
      expect(top(contact({ ...due, roles: ["operator"] }), level1)).toMatchObject({ title: "Reach out", generic: true });
    });

    it("ranks them after founder and ahead of the rest", () => {
      expect(top(contact({ ...due, roles: ["operator", "founder"] })).title).toBe("Ask how it's going and offer one way to help");
      expect(top(contact({ ...due, roles: ["corporate", "operator"] })).title).toBe("Ask what they're working on and who's great");
      expect(top(contact({ ...due, roles: ["mentor", "corporate"] })).title).toBe("Ask what they're buying and building");
      expect(top(contact({ ...due, roles: ["friend", "operator"] })).title).toBe("Ask what they're working on and who's great");
    });
  });

  it("topSteps returns the best step and up to two more, never padding with 'all good'", () => {
    const undated = contact({ openFollowUps: [{ id: "a", description: "Send memo", dueAt: null }] });
    expect(kinds(undated)).toEqual(["open_promise", "all_good"]); // the input that needs the filter
    const { next, more } = topSteps(undated, NOW, all);
    expect(next?.kind).toBe("open_promise");
    expect(more).toEqual([]);
  });
});

describe("shortName", () => {
  it("prefers the preferred name, skips honorifics and keeps kinship words with the name", () => {
    expect(shortName({ fullName: "Jonathan Ive", preferredName: "Jony" })).toBe("Jony");
    expect(shortName({ fullName: "Dr. Sarah Chen", preferredName: null })).toBe("Sarah");
    expect(shortName({ fullName: "Aunt Linda", preferredName: null })).toBe("Aunt Linda");
    expect(shortName({ fullName: "Prof Grandma Rose", preferredName: null })).toBe("Grandma Rose");
    expect(shortName({ fullName: "Mary Ann Lee", preferredName: null })).toBe("Mary");
    expect(shortName({ fullName: "Cher", preferredName: null })).toBe("Cher");
  });
});
