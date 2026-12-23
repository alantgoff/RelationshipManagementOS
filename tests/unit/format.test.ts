import { describe, expect, it } from "vitest";
import { relativeDue } from "@/lib/format";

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
