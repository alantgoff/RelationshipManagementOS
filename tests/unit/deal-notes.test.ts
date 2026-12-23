import { describe, expect, it } from "vitest";
import { dealFlowNotes, type DealLine } from "@/domain/deal-notes";
import { DEAL_STAGES } from "@/domain/enums";

/** Spec 0007 section 4: this week's deal flow as plain text for the Monday meeting. */

/** A Tuesday; the Monday of its week is Dec 21. */
const NOW = new Date("2026-12-22T15:00:00Z");
const ago = (days: number, hour = 12) => new Date(Date.UTC(2026, 11, 22 - days, hour));

const line = (company: string, fields: Partial<DealLine> = {}): DealLine => ({
  company,
  round: null,
  sector: null,
  stage: "new",
  stageSince: ago(1),
  sourceName: null,
  step: null,
  ...fields,
});
const notes = (lines: DealLine[], now = NOW, tz = "UTC") => dealFlowNotes(lines, now, tz);
const EMPTY = "Nothing new in deal flow this week.";

describe("dealFlowNotes", () => {
  it("writes the week, what is new, what moved and what is waiting, in that order", () => {
    const text = notes([
      line("Acme Robotics", { round: "seed", sector: "Robotics", sourceName: "Paul Chen", stageSince: ago(2) }),
      line("Loom Labs", { round: "series_a", stageSince: ago(6) }),
      line("Tidepool Energy", { stage: "diligence", stageSince: ago(3) }),
      line("Halcyon", { stage: "partner_meeting", stageSince: ago(20), step: { title: "Give Halcyon an answer after the partner meeting", urgency: "now" } }),
      line("Pine", { stage: "tracking", stageSince: ago(100), step: { title: "Check back with Pine", urgency: "now" } }),
    ]);
    expect(text).toBe(
      [
        "Deal flow, week of Dec 21",
        "",
        "New (2)",
        "- Acme Robotics · Seed · Robotics, from Paul Chen",
        "- Loom Labs · Series A",
        "",
        "Moved (1)",
        "- Tidepool Energy → Diligence",
        "",
        "Waiting on me (2)",
        "- Halcyon: Give Halcyon an answer after the partner meeting",
        "- Pine: Check back with Pine",
      ].join("\n"),
    );
  });

  it("says so when there is nothing to report", () => {
    expect(notes([])).toBe(EMPTY);
    // Old news, a clock that never started, and steps that can wait are all nothing to report.
    expect(
      notes([
        line("Old News", { stageSince: ago(30) }),
        line("No Clock", { stage: "met", stageSince: null }),
        line("Aster", { stage: "met", stageSince: ago(9), step: { title: "Decide on Aster", urgency: "soon" } }),
      ]),
    ).toBe(EMPTY);
  });

  it("leaves out a section with nothing in it", () => {
    expect(notes([line("Tidepool Energy", { stage: "diligence", stageSince: ago(3) })])).toBe("Deal flow, week of Dec 21\n\nMoved (1)\n- Tidepool Energy → Diligence");
    expect(notes([line("Halcyon", { stage: "met", stageSince: ago(20), step: { title: "Decide on Halcyon", urgency: "now" } })])).toBe(
      "Deal flow, week of Dec 21\n\nWaiting on me (1)\n- Halcyon: Decide on Halcyon",
    );
    expect(notes([line("Acme")])).toBe("Deal flow, week of Dec 21\n\nNew (1)\n- Acme");
  });

  it("counts a stage that started today or up to 7 calendar days ago, and no further back", () => {
    const added = (stageSince: Date | null) => notes([line("Acme", { stageSince })]);
    const moved = (stageSince: Date | null) => notes([line("Acme", { stage: "met", stageSince })]);
    for (const report of [added, moved]) {
      expect(report(ago(0, 1))).not.toBe(EMPTY);
      expect(report(NOW)).not.toBe(EMPTY);
      // Seven days ago counts whatever the hour: these are calendar days, not 24-hour periods.
      expect(report(ago(7, 0))).not.toBe(EMPTY);
      expect(report(ago(7, 23))).not.toBe(EMPTY);
      expect(report(ago(8, 23))).toBe(EMPTY);
      expect(report(ago(-1, 0))).toBe(EMPTY);
      expect(report(null)).toBe(EMPTY);
    }
  });

  it("leaves out the parts of a new company that are not known, with their separators", () => {
    const added = (fields: Partial<DealLine>) => notes([line("Acme", fields)]).split("\n").at(-1);
    expect(added({})).toBe("- Acme");
    expect(added({ round: "pre_seed" })).toBe("- Acme · Pre-seed");
    expect(added({ sector: "Fintech" })).toBe("- Acme · Fintech");
    expect(added({ sourceName: "Paul Chen" })).toBe("- Acme, from Paul Chen");
    expect(added({ round: "growth", sourceName: "Paul Chen" })).toBe("- Acme · Growth, from Paul Chen");
    expect(added({ sector: "Fintech", sourceName: "Paul Chen" })).toBe("- Acme · Fintech, from Paul Chen");
    expect(added({ round: "series_b", sector: "  ", sourceName: " " })).toBe("- Acme · Series B");
  });

  it("shows a move with the stage's label, wherever the deal went", () => {
    const moved = DEAL_STAGES.filter((s) => s !== "new").map((stage) => line(`Co ${stage}`, { stage, stageSince: ago(2) }));
    expect(notes(moved).split("\n").slice(2)).toEqual([
      "Moved (8)",
      "- Co met → Met",
      "- Co diligence → Diligence",
      "- Co partner_meeting → Partner meeting",
      "- Co term_sheet → Term sheet",
      "- Co won → Invested",
      "- Co passed → Passed",
      "- Co lost → Lost",
      "- Co tracking → Tracking",
    ]);
  });

  it("is waiting on the owner only for deals still open or being tracked whose step is due now", () => {
    const now = { title: "Do the thing", urgency: "now" as const };
    const waiting = (fields: Partial<DealLine>) => notes([line("Acme", { stageSince: ago(40), ...fields })]);
    for (const stage of ["new", "met", "diligence", "partner_meeting", "term_sheet", "tracking"] as const) {
      expect(waiting({ stage, step: now })).toBe("Deal flow, week of Dec 21\n\nWaiting on me (1)\n- Acme: Do the thing");
    }
    for (const stage of ["won", "passed", "lost"] as const) expect(waiting({ stage, step: now })).toBe(EMPTY);
    expect(waiting({ stage: "met", step: { title: "Do the thing", urgency: "soon" } })).toBe(EMPTY);
    expect(waiting({ stage: "met", step: { title: "Do the thing", urgency: "later" } })).toBe(EMPTY);
    expect(waiting({ stage: "met", step: null })).toBe(EMPTY);
  });

  it("keeps the order it was given, and lists a new company that is also waiting in both places", () => {
    const text = notes([
      line("Zephyr", { stageSince: ago(1), step: { title: "Take Paul's intro to Zephyr", urgency: "now" } }),
      line("Aster", { stageSince: ago(5) }),
      line("Mid", { stage: "won", stageSince: ago(1) }),
      line("Beta", { stage: "met", stageSince: ago(1) }),
    ]);
    expect(text.split("\n\n").slice(1)).toEqual(["New (2)\n- Zephyr\n- Aster", "Moved (2)\n- Mid → Invested\n- Beta → Met", "Waiting on me (1)\n- Zephyr: Take Paul's intro to Zephyr"]);
  });

  it("names the Monday of the current week, in the owner's timezone", () => {
    const week = (now: Date, tz = "UTC") => notes([line("Acme", { stageSince: now })], now, tz).split("\n")[0];
    expect(week(new Date("2026-12-21T00:30:00Z"))).toBe("Deal flow, week of Dec 21");
    // Sunday still belongs to the week that started the Monday before.
    expect(week(new Date("2026-12-27T23:00:00Z"))).toBe("Deal flow, week of Dec 21");
    expect(week(new Date("2026-12-28T00:30:00Z"))).toBe("Deal flow, week of Dec 28");
    expect(week(new Date("2027-01-01T12:00:00Z"))).toBe("Deal flow, week of Dec 28");
    // 00:30 UTC on Monday is still Sunday evening in New York, and already Monday in Berlin.
    expect(week(new Date("2026-12-21T00:30:00Z"), "America/New_York")).toBe("Deal flow, week of Dec 14");
    expect(week(new Date("2026-12-20T23:30:00Z"), "Europe/Berlin")).toBe("Deal flow, week of Dec 21");
    // An unknown timezone falls back to UTC instead of failing the page.
    expect(week(new Date("2026-12-21T00:30:00Z"), "Not/AZone")).toBe("Deal flow, week of Dec 21");
  });

  it("counts the 7 days as calendar days in the owner's timezone", () => {
    // 1am UTC on Dec 14 is still Dec 13 in New York: 7 days before Dec 21 in UTC, 8 in New York.
    const lines = [line("Edge Case", { stageSince: new Date("2026-12-14T01:00:00Z") })];
    const now = new Date("2026-12-21T12:00:00Z");
    expect(notes(lines, now, "UTC")).toBe("Deal flow, week of Dec 21\n\nNew (1)\n- Edge Case");
    expect(notes(lines, now, "America/New_York")).toBe(EMPTY);
    // 7 days and an hour apart, yet 8 calendar days in Auckland: 11:30pm on Dec 14 to 12:30am on Dec 22.
    const late = [line("Late Entry", { stage: "met", stageSince: new Date("2026-12-14T10:30:00Z") })];
    const justPastMidnight = new Date("2026-12-21T11:30:00Z");
    expect(notes(late, justPastMidnight, "UTC")).toBe("Deal flow, week of Dec 21\n\nMoved (1)\n- Late Entry → Met");
    expect(notes(late, justPastMidnight, "Pacific/Auckland")).toBe(EMPTY);
  });
});
