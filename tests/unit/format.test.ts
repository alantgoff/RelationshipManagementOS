import { describe, expect, it } from "vitest";
import { lastSpoke } from "@/components/deal-display";
import { daysAgo, relativeDue } from "@/lib/format";

/**
 * A date with no time is stored at noon where the owner is (the log dialog and
 * the agent both do). It must read as that calendar day all day, and as
 * overdue only once the day has ended there.
 */
describe("relativeDue", () => {
  const NY = "America/New_York";
  // Noon in New York on these December days.
  const noon = (day: number) => new Date(`2026-12-${day}T17:00:00Z`);
  const TUESDAY_9AM = new Date("2026-12-22T14:00:00Z");
  const TUESDAY_1PM = new Date("2026-12-22T18:00:00Z");
  const TUESDAY_1130PM = new Date("2026-12-23T04:30:00Z");
  const WEDNESDAY_0030AM = new Date("2026-12-23T05:30:00Z");

  const table: [number, string][] = [
    [19, "3d overdue"],
    [21, "1d overdue"],
    [22, "today"],
    [23, "tomorrow"],
    [25, "in 3d"],
  ];

  it.each(table)("in the owner's timezone, a promise due Dec %i reads %j all of Tuesday", (day, words) => {
    for (const now of [TUESDAY_9AM, TUESDAY_1PM, TUESDAY_1130PM]) expect(relativeDue(noon(day), now, NY)).toBe(words);
  });

  it.each(table)("with no timezone given, a promise stored at noon (Dec %i) still reads %j all of Tuesday", (day, words) => {
    for (const now of [TUESDAY_9AM, TUESDAY_1PM, TUESDAY_1130PM]) expect(relativeDue(noon(day), now)).toBe(words);
  });

  it("a promise for today is overdue only once the day has ended", () => {
    expect(relativeDue(noon(22), TUESDAY_1130PM, NY)).toBe("today");
    expect(relativeDue(noon(22), WEDNESDAY_0030AM, NY)).toBe("1d overdue");
    expect(relativeDue(noon(22), TUESDAY_1130PM)).toBe("today");
    expect(relativeDue(noon(22), WEDNESDAY_0030AM)).toBe("1d overdue");
  });

  it("a reminder kept at 09:00 reads as its day from midnight to midnight in the owner's timezone", () => {
    const tuesday9am = TUESDAY_9AM;
    expect(relativeDue(tuesday9am, new Date("2026-12-22T05:30:00Z"), NY)).toBe("today"); // 00:30, before it
    expect(relativeDue(tuesday9am, TUESDAY_1130PM, NY)).toBe("today"); // 23:30, long after it
    expect(relativeDue(tuesday9am, new Date("2026-12-22T04:30:00Z"), NY)).toBe("tomorrow"); // Monday 23:30
    expect(relativeDue(tuesday9am, WEDNESDAY_0030AM, NY)).toBe("1d overdue");
  });

  it("counts days where the owner is, not on the server's clock", () => {
    // 09:00 on Wednesday in Auckland is still Tuesday in UTC; noon there is 23:00 UTC the day before.
    const auckland = "Pacific/Auckland";
    const wednesdayNoon = new Date("2026-12-22T23:00:00Z");
    const wednesday9am = new Date("2026-12-22T20:00:00Z");
    expect(relativeDue(wednesdayNoon, wednesday9am, auckland)).toBe("today");
    expect(relativeDue(new Date("2026-12-23T23:00:00Z"), wednesday9am, auckland)).toBe("tomorrow");
    expect(relativeDue(new Date("2026-12-24T23:00:00Z"), wednesday9am, auckland)).toBe("in 2d");
  });

  it("no date", () => {
    expect(relativeDue(null)).toBe("no date");
    expect(relativeDue(undefined, TUESDAY_9AM, NY)).toBe("no date");
  });
});

/**
 * How long since the last conversation, on a person's page, the People list
 * and This week. Whole calendar days where the owner is, the same count the
 * company pages print, so the two never give different answers.
 */
describe("daysAgo", () => {
  const NY = "America/New_York";
  const TUESDAY_9AM = new Date("2026-12-22T14:00:00Z");
  const TUESDAY_1130PM = new Date("2026-12-23T04:30:00Z");
  const WEDNESDAY_0030AM = new Date("2026-12-23T05:30:00Z");

  it("a conversation dated to a day (stored at noon) is yesterday from midnight, not from the next noon", () => {
    const mondayNoon = new Date("2026-12-21T17:00:00Z");
    expect(daysAgo(mondayNoon, NY, new Date("2026-12-22T04:30:00Z"))).toBe("today"); // Monday 23:30
    expect(daysAgo(mondayNoon, NY, new Date("2026-12-22T05:30:00Z"))).toBe("yesterday"); // Tuesday 00:30
    expect(daysAgo(mondayNoon, NY, TUESDAY_9AM)).toBe("yesterday"); // 21 hours on, still before noon
    expect(daysAgo(mondayNoon, NY, TUESDAY_1130PM)).toBe("yesterday");
    expect(daysAgo(mondayNoon, NY, WEDNESDAY_0030AM)).toBe("2 days ago");
  });

  it("a meeting on Dec 6 read at 1:33 am on Dec 23 was 17 days ago, not 16", () => {
    expect(daysAgo(new Date("2026-12-06T17:00:00Z"), NY, new Date("2026-12-23T06:33:00Z"))).toBe("17 days ago");
  });

  it("an evening conversation stored at its real time counts from its day in New York, not the day it was in UTC", () => {
    const mondayNinePm = new Date("2026-12-22T02:00:00Z"); // 9 pm on Monday Dec 21 in New York
    expect(daysAgo(mondayNinePm, NY, new Date("2026-12-22T04:30:00Z"))).toBe("today"); // Monday 23:30
    expect(daysAgo(mondayNinePm, NY, TUESDAY_9AM)).toBe("yesterday"); // 12 hours on
    expect(daysAgo(mondayNinePm, NY, TUESDAY_1130PM)).toBe("yesterday");
    expect(daysAgo(mondayNinePm, NY, WEDNESDAY_0030AM)).toBe("2 days ago"); // 27 hours on, two days by the calendar
  });

  it("says what the company page says for the same conversation, at any hour", () => {
    const conversations = [new Date("2026-12-06T17:00:00Z"), new Date("2026-12-21T17:00:00Z"), new Date("2026-12-22T02:00:00Z")];
    for (const at of conversations) {
      for (const now of [TUESDAY_9AM, TUESDAY_1130PM, WEDNESDAY_0030AM, new Date("2026-12-23T06:33:00Z")]) {
        expect(`last spoke ${daysAgo(at, NY, now)}`).toBe(lastSpoke(at, now, NY));
      }
    }
  });

  it("counts days where the owner is, not on the server's clock", () => {
    // Wednesday 09:00 in Auckland is Tuesday 20:00 in UTC; a call at 23:00 on Tuesday there was 10:00 UTC that day.
    const auckland = "Pacific/Auckland";
    expect(daysAgo(new Date("2026-12-22T10:00:00Z"), auckland, new Date("2026-12-22T20:00:00Z"))).toBe("yesterday");
  });

  it("nobody spoken to yet, and a conversation dated ahead", () => {
    expect(daysAgo(null, NY)).toBe("never");
    expect(daysAgo(undefined, NY, TUESDAY_9AM)).toBe("never");
    expect(daysAgo(new Date("2026-12-24T17:00:00Z"), NY, TUESDAY_9AM)).toBe("today");
  });
});
