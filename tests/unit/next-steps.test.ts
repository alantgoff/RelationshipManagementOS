import { describe, expect, it } from "vitest";
import { nextSteps, topSteps, type ContactSnapshot } from "@/domain/next-steps";
import { featuresAt, MAX_LEVEL } from "@/domain/progression";

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const all = featuresAt(MAX_LEVEL);
const level1 = featuresAt(1);

function contact(over: Partial<ContactSnapshot> = {}): ContactSnapshot {
  return {
    id: "p1",
    name: "Priya",
    health: "warm",
    cadenceDays: 21,
    lastContactAt: daysAgo(15),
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

const top = (c: ContactSnapshot, f = all) => nextSteps(c, NOW, f)[0];

describe("next-step decision model (spec 0004)", () => {
  it("NS-1: an overdue promise outranks everything else", () => {
    const c = contact({
      health: "cold",
      lastContactAt: daysAgo(60),
      roles: ["prospective_lp"],
      lpStage: "first_meeting",
      openFollowUps: [{ id: "f1", description: "Send the Fund I deck", dueAt: daysAgo(3) }],
      openReminders: [{ id: "r1", reason: "Birthday", dueAt: daysAgo(1) }],
      pendingDrafts: 1,
      introducedBy: { name: "Leo", at: daysAgo(2) },
    });
    const steps = nextSteps(c, NOW, all);
    expect(steps[0]).toMatchObject({ kind: "keep_promise", title: "Send the Fund I deck", followUpId: "f1", urgency: "now" });
    expect(steps[0].why).toBe("You promised this; it was due 3 days ago.");
    expect(steps.map((s) => s.kind).slice(0, 4)).toEqual(["keep_promise", "reminder", "send_draft", "meet_intro"]);
  });

  it("NS-2: an active LP untouched for 12 days gets the stage playbook, naming the stage and the next milestone", () => {
    const s = top(contact({ health: "warm", lastContactAt: daysAgo(12), roles: ["prospective_lp"], lpStage: "first_meeting" }));
    expect(s).toMatchObject({ kind: "advance_lp", title: "Send the deck and offer data room access", nextStage: "data_room", urgency: "now" });
    expect(s.why).toBe("In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.");
  });

  it("an active LP touched recently gets a low-key 'next in the raise', not a nudge", () => {
    const steps = nextSteps(contact({ health: "fresh", lastContactAt: daysAgo(4), roles: ["prospective_lp"], lpStage: "data_room" }), NOW, all);
    expect(steps[0]).toMatchObject({ kind: "raise_next", title: "Answer diligence questions and ask where they land", urgency: "later", nextStage: "soft_commit" });
    expect(steps.map((s) => s.kind)).toEqual(["raise_next", "all_good"]);
  });

  it("NS-3: a fresh intro not yet followed up beats a generic first contact", () => {
    const steps = nextSteps(contact({ health: "never", lastContactAt: null, roles: ["founder"], introducedBy: { name: "Leo", at: daysAgo(3) } }), NOW, all);
    expect(steps[0]).toMatchObject({ kind: "meet_intro", title: "Follow up on Leo's intro", why: "Leo introduced you 3 days ago and you haven't connected yet." });
    expect(steps.map((s) => s.kind)).not.toContain("first_contact");
    // Once they've met, the intro no longer drives anything.
    expect(nextSteps(contact({ health: "fresh", lastContactAt: daysAgo(1), introducedBy: { name: "Leo", at: daysAgo(3) } }), NOW, all).map((s) => s.kind)).toEqual(["all_good"]);
  });

  it("closes the loop with whoever made an intro once you've met the person", () => {
    const leo = contact({ name: "Leo", health: "fresh", lastContactAt: daysAgo(10), introsGiven: [{ toName: "Dana", at: daysAgo(10), metAt: daysAgo(5) }] });
    expect(top(leo)).toMatchObject({ kind: "close_intro_loop", title: "Thank Leo and say how it went with Dana" });
    // Not before meeting, not after talking to Leo again, not long after.
    expect(nextSteps({ ...leo, introsGiven: [{ toName: "Dana", at: daysAgo(10), metAt: null }] }, NOW, all)[0].kind).toBe("all_good");
    expect(nextSteps({ ...leo, lastContactAt: daysAgo(2) }, NOW, all)[0].kind).toBe("all_good");
    expect(nextSteps({ ...leo, lastContactAt: daysAgo(90), health: "cold", introsGiven: [{ toName: "Dana", at: daysAgo(90), metAt: daysAgo(80) }] }, NOW, all)[0].kind).toBe("reach_out");
  });

  it("NS-4: at level 1 the wording is plain, though saved promises, reminders, drafts and intros still count", () => {
    const rich = contact({
      health: "cold",
      lastContactAt: daysAgo(40),
      roles: ["prospective_lp"],
      lpStage: "first_meeting",
      dealSourceQuality: "high",
      openFollowUps: [{ id: "f1", description: "Send deck", dueAt: daysAgo(3) }],
      openReminders: [{ id: "r1", reason: "Birthday", dueAt: daysAgo(1) }],
      pendingDrafts: 2,
      introducedBy: { name: "Leo", at: daysAgo(3) },
    });
    const steps = nextSteps(rich, NOW, level1);
    // Data shows at any level; the LP playbook and role wording wait for their levels.
    expect(steps.map((s) => s.kind)).toEqual(["keep_promise", "reminder", "send_draft", "meet_intro", "reach_out"]);
    expect(steps.at(-1)).toMatchObject({ kind: "reach_out", title: "Reach out", generic: true, why: "It's been 40 days; you aim for every 21." });
    expect(steps.map((s) => s.kind)).not.toContain("advance_lp");
    expect(top(contact({ health: "never", lastContactAt: null, roles: ["founder"] }), level1)).toMatchObject({ title: "Reach out for the first time", generic: true });
  });

  it("NS-5: fresh and warm contacts need nothing yet, and say when the next touch is due", () => {
    const s = top(contact({ health: "warm", lastContactAt: daysAgo(15), cadenceDays: 21 }));
    expect(s).toMatchObject({ kind: "all_good", title: "Nothing needed right now", urgency: "later" });
    expect(s.why).toBe("You were in touch 15 days ago; next touch around Sep 30.");
    expect(s.dueBy?.toISOString()).toBe(new Date(daysAgo(15).getTime() + 21 * 86_400_000).toISOString());
  });

  it("words the reach-out by the most fund-relevant role, and by deal-source rating", () => {
    const due = { health: "cold" as const, lastContactAt: daysAgo(70) };
    expect(top(contact({ ...due, roles: ["friend", "co_investor"] })).title).toBe("Compare notes on a deal you're looking at");
    expect(top(contact({ ...due, roles: ["committed_lp"], lpStage: "committed" })).title).toBe("Share a portfolio update");
    expect(top(contact({ ...due, roles: ["deal_source"], dealSourceQuality: "high" })).title).toBe("Ask what they're seeing");
    expect(top(contact({ ...due, roles: ["deal_source"], dealSourceQuality: "low" })).title).toBe("Light check-in");
    expect(top(contact({ ...due, roles: ["deal_source"] })).title).toBe("Ask what they're seeing, then rate them as a source");
    expect(top(contact({ ...due, roles: ["prospective_lp"], lpStage: "passed" })).title).toBe("Send a light update and ask who else might be a fit");
    expect(top(contact({ ...due, roles: ["other"] }))).toMatchObject({ title: "Reach out", generic: true });
  });

  it("scores cold above due, and colder above less cold", () => {
    const cold = top(contact({ health: "cold", lastContactAt: daysAgo(40) }));
    const colder = top(contact({ health: "cold", lastContactAt: daysAgo(80) }));
    const due = top(contact({ health: "due", lastContactAt: daysAgo(25) }));
    expect([due.score < cold.score, cold.score < colder.score]).toEqual([true, true]);
    expect([cold.urgency, due.urgency]).toEqual(["now", "soon"]);
  });

  it("treats promises by date: overdue now, within a week soon, undated later, far off not at all", () => {
    const c = contact({
      openFollowUps: [
        { id: "a", description: "Overdue", dueAt: daysAgo(2) },
        { id: "b", description: "Soon", dueAt: daysAgo(-3) },
        { id: "c", description: "Undated", dueAt: null },
        { id: "d", description: "Far off", dueAt: daysAgo(-30) },
      ],
    });
    expect(nextSteps(c, NOW, all).map((s) => [s.kind, s.title])).toEqual([
      ["keep_promise", "Overdue"],
      ["promise_soon", "Soon"],
      ["open_promise", "Undated"],
      ["all_good", "Nothing needed right now"],
    ]);
  });

  it("ignores reminders not yet due and asks for a cadence when there is none", () => {
    const steps = nextSteps(contact({ health: "no_cadence", cadenceDays: null, openReminders: [{ id: "r", reason: "Later", dueAt: daysAgo(-2) }] }), NOW, all);
    expect(steps.map((s) => s.kind)).toEqual(["set_cadence"]);
  });

  it("topSteps returns the best step and up to two more, never padding with 'all good'", () => {
    const { next, more } = topSteps(contact({ openFollowUps: [{ id: "a", description: "Send memo", dueAt: daysAgo(1) }] }), NOW, all);
    expect(next?.kind).toBe("keep_promise");
    expect(more).toEqual([]);
  });
});
