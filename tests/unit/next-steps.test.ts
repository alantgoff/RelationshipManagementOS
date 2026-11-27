import { describe, expect, it } from "vitest";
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

    it("never shows the same action twice, and 'nothing needed' only stands alone", () => {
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

    it("when the next touch falls due today by the calendar, says so instead of 'nothing needed'", () => {
      const s = top(contact({ health: "warm", cadenceDays: 21, lastContactAt: new Date(NOW.getTime() - 21.4 * 86_400_000) }));
      expect(s).toMatchObject({ kind: "reach_out", urgency: "soon", why: "You aim for every 21 days, and that's today." });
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
      expect(top(contact({ pendingDrafts: 2 }))).toMatchObject({ title: "Send the 2 drafts that are waiting", why: "Your assistant drafted them; reply 👍 on iMessage as each one is sent." });
      expect(top(contact({ openReminders: [{ id: "r", reason: "dana's birthday", dueAt: daysAgo(0) }] }))).toMatchObject({ title: "Dana's birthday", why: "Your reminder for today." });
    });

    it("asks for a cadence when there is none, and ignores reminders not yet due", () => {
      expect(kinds(contact({ health: "no_cadence", cadenceDays: null, openReminders: [{ id: "r", reason: "Later", dueAt: daysAgo(-2) }] }))).toEqual(["set_cadence"]);
    });
  });

  it("topSteps returns the best step and up to two more, never padding with 'all good'", () => {
    const { next, more } = topSteps(contact({ openFollowUps: [{ id: "a", description: "Send memo", dueAt: daysAgo(1) }] }), NOW, all);
    expect(next?.kind).toBe("keep_promise");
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
