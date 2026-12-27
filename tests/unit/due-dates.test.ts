import { describe, expect, it } from "vitest";
import { weekIndex } from "@/domain/capacity";
import { dueDateHint, suggestDueDate } from "@/domain/due-dates";
import { addDays } from "@/lib/time";

const MONDAY = "2026-12-21";
const FRIDAY = "2026-12-25";
const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";

const date = (text: string, today = MONDAY) => suggestDueDate(text, today)?.date ?? null;
const phrase = (text: string, today = MONDAY) => suggestDueDate(text, today)?.phrase ?? null;

describe("suggestDueDate (spec 0005 §4)", () => {
  it.each([
    ["send deck Friday", "2026-12-25"],
    ["next Friday", "2027-01-01"],
    ["next week", "2027-01-01"],
    ["end of month", "2026-12-31"],
    ["Jan 15", "2027-01-15"],
    ["by 12/24", "2026-12-24"],
    ["12/24", null],
    ["deck from Friday's meeting", null],
    ["may send the memo", null],
  ])("LS-6: %j on Monday 2026-12-21 gives %s", (text, expected) => {
    expect(date(text)).toBe(expected);
  });

  it.each([
    ["by fri", "2026-12-25"],
    ["tomorrow", "2026-12-22"],
    ["in 2 weeks", "2027-01-04"],
    ["in a month", "2027-01-20"],
    ["next month", "2027-01-31"],
    ["by the 15th", "2027-01-15"],
    ["the 15th", null],
    ["by 13/45", null],
    ["since Monday", null],
    ["for Friday", null],
    ["on Friday", "2026-12-25"],
  ])("%j gives %s", (text, expected) => {
    expect(date(text)).toBe(expected);
  });

  it("finds nothing in words that name no day", () => {
    expect(suggestDueDate("", MONDAY)).toBeNull();
    expect(suggestDueDate("send the deck and the model", MONDAY)).toBeNull();
    expect(suggestDueDate("intro to Dana at Sequoia", MONDAY)).toBeNull();
  });

  describe("two phrases that name one day together", () => {
    it.each([
      ["send it by EOD Friday", "2026-12-25", "EOD Friday"],
      ["by end of day on Thursday", "2026-12-24", "end of day on Thursday"],
      ["by the end of the day Wednesday", "2026-12-23", "the end of the day Wednesday"],
      ["close of business tomorrow", "2026-12-22", "close of business tomorrow"],
      ["EOD next Tuesday", "2026-12-29", "EOD next Tuesday"],
      ["send the deck Friday next week", "2027-01-01", "Friday next week"],
      ["Monday of next week", "2026-12-28", "Monday of next week"],
      ["by wed next week", "2026-12-30", "wed next week"],
      ["next week on Tuesday", "2026-12-29", "next week on Tuesday"],
      ["next week Thursday", "2026-12-31", "next week Thursday"],
    ])("%j gives %s, read from %j", (text, expected, words) => {
      expect(suggestDueDate(text, MONDAY)).toEqual({ date: expected, phrase: words });
    });

    it("the week after today's, whatever today is", () => {
      for (const today of [MONDAY, FRIDAY, SUNDAY]) expect(date("Monday next week", today)).toBe("2026-12-28");
      expect(date("EOD Friday", FRIDAY)).toBe(FRIDAY);
      expect(date("EOD Friday", SATURDAY)).toBe("2027-01-01");
    });

    it("reads 'the end of the day' as a deadline only after by, before or until, or before a day", () => {
      expect(suggestDueDate("send the model by the end of the day", MONDAY)).toEqual({ date: MONDAY, phrase: "the end of the day" });
      expect(date("before end of the day")).toBe(MONDAY);
      expect(date("close of business")).toBe(MONDAY);
      expect(date("at the end of the day it's their call")).toBeNull();
      expect(date("the end of the day")).toBeNull();
      expect(date("corn on the cob")).toBeNull();
    });
  });

  describe("rule 1: today and tomorrow", () => {
    it.each(["today", "tonight", "eod", "end of day", "send it by EOD"])("%j is today", (text) => {
      expect(date(text)).toBe(MONDAY);
    });
    it.each(["tomorrow", "tmrw", "call her tomorrow morning"])("%j is the day after", (text) => {
      expect(date(text)).toBe("2026-12-22");
      expect(date(text, "2026-12-31")).toBe("2027-01-01");
    });
    it("only reads whole words, and not the figure of speech", () => {
      expect(date("todays")).toBeNull();
      expect(date("eodx")).toBeNull();
      expect(date("at the end of the day it's their call")).toBeNull();
    });
  });

  describe("rule 2: in N days, weeks, months", () => {
    it.each([
      ["in 3 days", "2026-12-24"],
      ["in 1 day", "2026-12-22"],
      ["in a day", "2026-12-22"],
      ["in a week", "2026-12-28"],
      ["in an hour", null],
      ["in one week", "2026-12-28"],
      ["in two weeks", "2027-01-04"],
      ["in three days", "2026-12-24"],
      ["in four weeks", "2027-01-18"],
      ["in five days", "2026-12-26"],
      ["in six months", "2027-06-19"],
      ["in seven days", null],
      ["in 2 months", "2027-02-19"],
      ["within 2 weeks", null],
      ["in 2 years", null],
    ])("%j gives %s", (text, expected) => {
      expect(date(text)).toBe(expected);
    });

    it("reads at most 365 days ahead", () => {
      expect(date("in 365 days")).toBe("2027-12-21");
      expect(date("in 366 days")).toBeNull();
      expect(date("in 52 weeks")).toBe("2027-12-20");
      expect(date("in 53 weeks")).toBeNull();
      expect(date("in 12 months")).toBe("2027-12-16");
      expect(date("in 13 months")).toBeNull();
    });
  });

  describe("rule 3: weeks mean their Friday", () => {
    it("next week is the Friday of next week, whatever today is", () => {
      for (const today of [MONDAY, FRIDAY, SATURDAY, SUNDAY]) expect(date("next week", today)).toBe("2027-01-01");
      expect(date("next week", "2026-12-28")).toBe("2027-01-08");
    });
    it.each(["this week", "end of week", "end of the week", "eow"])("%j is this Friday, or today from Friday to Sunday", (text) => {
      expect(date(text, MONDAY)).toBe(FRIDAY);
      expect(date(text, "2026-12-24")).toBe(FRIDAY);
      expect(date(text, FRIDAY)).toBe(FRIDAY);
      expect(date(text, SATURDAY)).toBe(SATURDAY);
      expect(date(text, SUNDAY)).toBe(SUNDAY);
    });
  });

  describe("rule 4: months mean their last day", () => {
    it.each(["end of month", "end of the month", "eom"])("%j is the last day of this month", (text) => {
      expect(date(text)).toBe("2026-12-31");
      expect(date(text, "2026-12-31")).toBe("2026-12-31");
      expect(date(text, "2027-02-10")).toBe("2027-02-28");
      expect(date(text, "2028-02-10")).toBe("2028-02-29");
    });
    it("next month is the last day of next month", () => {
      expect(date("next month")).toBe("2027-01-31");
      expect(date("next month", "2027-01-31")).toBe("2027-02-28");
      expect(date("next month", "2028-01-31")).toBe("2028-02-29");
      expect(date("next month", "2027-03-15")).toBe("2027-04-30");
    });
  });

  describe("rule 5: next {weekday}", () => {
    it("is that day in the next Monday-Sunday week", () => {
      expect(date("next Monday")).toBe("2026-12-28");
      expect(date("next Sunday")).toBe("2027-01-03");
      expect(date("next Friday", FRIDAY)).toBe("2027-01-01");
      expect(date("next Friday", SATURDAY)).toBe("2027-01-01");
      // On a Sunday, next week starts tomorrow.
      expect(date("next Monday", SUNDAY)).toBe("2026-12-28");
      expect(date("next Sunday", SUNDAY)).toBe("2027-01-03");
    });
    it("reads short names too, and beats the bare weekday inside it", () => {
      expect(suggestDueDate("next fri", MONDAY)).toEqual({ date: "2027-01-01", phrase: "next fri" });
      expect(suggestDueDate("call next Tuesday", MONDAY)).toEqual({ date: "2026-12-29", phrase: "next Tuesday" });
    });
  });

  describe("rule 6: a weekday name", () => {
    it.each([
      ["Monday", "2026-12-21"],
      ["Tuesday", "2026-12-22"],
      ["Wednesday", "2026-12-23"],
      ["Thursday", "2026-12-24"],
      ["Friday", "2026-12-25"],
      ["Saturday", "2026-12-26"],
      ["Sunday", "2026-12-27"],
    ])("%s, spelled out, is read anywhere as the first one on or after today", (name, expected) => {
      expect(date(`send the deck ${name}`)).toBe(expected);
      expect(date(name.toLowerCase())).toBe(expected);
    });

    it("on a Friday, Friday is today; the day after, it is next week's", () => {
      expect(date("Friday", FRIDAY)).toBe(FRIDAY);
      expect(date("Friday", SATURDAY)).toBe("2027-01-01");
      expect(date("Monday", SUNDAY)).toBe("2026-12-28");
    });

    it.each([
      ["by mon", "2026-12-21"],
      ["by tue", "2026-12-22"],
      ["on tues", "2026-12-22"],
      ["this wed", "2026-12-23"],
      ["before thu", "2026-12-24"],
      ["until thur", "2026-12-24"],
      ["till thurs", "2026-12-24"],
      ["by fri", "2026-12-25"],
      ["on sat", "2026-12-26"],
      ["by sun", "2026-12-27"],
      ["by  fri.", "2026-12-25"],
    ])("a short name counts directly after by, on, this, before, until, till: %j", (text, expected) => {
      expect(date(text)).toBe(expected);
    });

    it.each(["call mon", "sat down with the team", "the sun is out", "wed them", "fri", "by the fri", "send it thurs"])("a short name anywhere else is not read: %j", (text) => {
      expect(date(text)).toBeNull();
    });

    it.each(["last", "from", "since", "for", "of", "about", "at"])("is skipped after %j", (word) => {
      expect(date(`${word} Friday`)).toBeNull();
      expect(date(`notes ${word.toUpperCase()} friday`)).toBeNull();
    });

    it("is skipped before 's, and never read out of a plural", () => {
      expect(date("prep for Friday's meeting")).toBeNull();
      expect(date("by Friday’s close")).toBeNull();
      expect(date("by fri's close")).toBeNull();
      expect(date("free on Fridays")).toBeNull();
    });

    it("a skipped weekday does not hide a later one", () => {
      expect(suggestDueDate("notes from Monday's call, send by Thursday", MONDAY)).toEqual({ date: "2026-12-24", phrase: "Thursday" });
      expect(suggestDueDate("since Monday; due Wednesday", MONDAY)).toEqual({ date: "2026-12-23", phrase: "Wednesday" });
    });
  });

  describe("rule 7: a month and a day", () => {
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    it.each(months.map((name, i) => [name, String(i + 1).padStart(2, "0")]))("%s, spelled or as 3 letters, before or after the day", (name, mm) => {
      // On New Year's Day every 5th is still to come this year.
      const NEW_YEAR = "2027-01-01";
      const expected = `2027-${mm}-05`;
      expect(date(`${name} 5`, NEW_YEAR)).toBe(expected);
      expect(date(`${name.slice(0, 3)} 5th`, NEW_YEAR)).toBe(expected);
      expect(date(`the 5th of ${name}`, NEW_YEAR)).toBe(expected);
      // "5 may" is as likely "5 may come": before may and march the day needs an ordinal or "of".
      expect(date(`5 ${name.slice(0, 3).toLowerCase()}`, NEW_YEAR)).toBe(name === "May" ? null : expected);
    });

    it("is this year's, or next year's when that is within 120 days", () => {
      expect(date("Dec 24")).toBe("2026-12-24");
      expect(date("december 31st")).toBe("2026-12-31");
      expect(date("Dec 21")).toBe("2026-12-21");
      expect(date("Dec. 24")).toBe("2026-12-24");
      expect(date("15 of January")).toBe("2027-01-15");
      // 120 days after Dec 21 is Apr 20.
      expect(date("Apr 20")).toBe("2027-04-20");
      expect(date("the 20th of April")).toBe("2027-04-20");
      // Further off, a date that has passed was a reference or a deadline typed late: no day, not next year's.
      expect(date("Apr 21")).toBeNull();
      expect(date("Dec 20")).toBeNull();
      expect(date("Sep 30")).toBeNull();
      // A date still to come this year is read however far off.
      expect(date("Dec 20", "2026-01-05")).toBe("2026-12-20");
    });

    it("a month word with no day never matches", () => {
      for (const text of ["may", "in May", "March", "may send the memo", "May 2027", "March 3pm", "sept 5"]) expect(date(text)).toBeNull();
    });

    it("only reads real dates", () => {
      expect(date("Feb 30")).toBeNull();
      expect(date("June 31")).toBeNull();
      expect(date("31 June")).toBeNull();
      expect(date("Jan 0")).toBeNull();
      expect(date("Jan 32")).toBeNull();
      // Neither 2026 nor 2027 has a Feb 29; the next one is 2028's, read once it is within 120 days.
      expect(date("Feb 29")).toBeNull();
      expect(date("Feb 29", "2027-03-01")).toBeNull();
      expect(date("Feb 29", "2027-11-15")).toBe("2028-02-29");
      expect(date("Feb 29", "2028-02-01")).toBe("2028-02-29");
    });

    it("a year written after the day names it", () => {
      expect(suggestDueDate("Jan 15, 2027", MONDAY)).toEqual({ date: "2027-01-15", phrase: "Jan 15" });
      expect(date("15 Jan 2027")).toBe("2027-01-15");
      // Nothing is guessed, so the 120-day reach does not apply: the day is read however far off.
      expect(date("Jan 15, 2028")).toBe("2028-01-15");
      expect(date("15 Jan 2028")).toBe("2028-01-15");
      expect(date("final close by Mar 15, 2027", "2026-06-01")).toBe("2027-03-15");
      expect(date("Sep 30", "2026-12-21")).toBeNull();
      expect(date("Sep 30, 2027", "2026-12-21")).toBe("2027-09-30");
      // A written day that has passed, or is no real day, is no deadline.
      expect(date("Dec 24 2025")).toBeNull();
      expect(date("Dec 20, 2026", "2026-12-21")).toBeNull();
      expect(date("Feb 29, 2027")).toBeNull();
      // A number that is no year is not held against the date.
      expect(date("Jan 15 5000 signups")).toBe("2027-01-15");
    });

    it("the longer reading beats rule 8's \"the 15th\"", () => {
      expect(suggestDueDate("by the 15th of March", MONDAY)).toEqual({ date: "2027-03-15", phrase: "the 15th of March" });
    });
  });

  describe("rule 8: m/d and \"the 15th\"", () => {
    it.each(["by", "on", "before", "due", "until"])("are read directly after %j", (word) => {
      expect(suggestDueDate(`${word} 12/24`, MONDAY)).toEqual({ date: "2026-12-24", phrase: "12/24" });
      expect(suggestDueDate(`${word} the 15th`, MONDAY)).toEqual({ date: "2027-01-15", phrase: "the 15th" });
    });

    it.each(["12/24", "send 12/24", "till 12/24", "by about 12/24", "the 15th", "around the 15th", "by 15th", "by the 15"])("%j is not read", (text) => {
      expect(date(text)).toBeNull();
    });

    it("m/d is month first, a real date, this year or early next", () => {
      expect(date("by 1/5")).toBe("2027-01-05");
      expect(date("by 01/05")).toBe("2027-01-05");
      expect(date("on 12/21")).toBe("2026-12-21");
      // Yesterday's date is a deadline typed late, not one a year away.
      expect(date("due 12/20")).toBeNull();
      for (const text of ["by 13/45", "by 24/12", "by 2/30", "by 0/5", "by 5/0", "by 2/29"]) expect(date(text)).toBeNull();
      // Not m/d: a full date or a longer number.
      expect(date("by 12/24/2026")).toBeNull();
      expect(date("by 12/245")).toBeNull();
    });

    it("the Nth is the first such day on or after today", () => {
      expect(date("by the 21st")).toBe("2026-12-21");
      expect(date("by the 22nd")).toBe("2026-12-22");
      expect(date("by the 23rd")).toBe("2026-12-23");
      expect(date("by the 31st")).toBe("2026-12-31");
      expect(date("by the 1st")).toBe("2027-01-01");
      expect(date("by the 20th")).toBe("2027-01-20");
      expect(date("by the 0th")).toBeNull();
      expect(date("by the 32nd")).toBeNull();
      // A month without that day is passed over.
      expect(date("by the 31st", "2027-04-02")).toBe("2027-05-31");
      expect(date("by the 30th", "2027-01-31")).toBe("2027-03-30");
    });
  });

  describe("choosing between matches", () => {
    it("the match that starts earliest wins", () => {
      expect(suggestDueDate("tomorrow or Friday", MONDAY)).toEqual({ date: "2026-12-22", phrase: "tomorrow" });
      expect(suggestDueDate("Friday or tomorrow", MONDAY)).toEqual({ date: "2026-12-25", phrase: "Friday" });
      expect(suggestDueDate("send the model by Jan 15, the deck next week", MONDAY)).toEqual({ date: "2027-01-15", phrase: "Jan 15" });
      expect(suggestDueDate("by 13/45 or tomorrow", MONDAY)).toEqual({ date: "2026-12-22", phrase: "tomorrow" });
    });

    it("the longest wins at the same place", () => {
      expect(suggestDueDate("on the 3rd of Feb", MONDAY)).toEqual({ date: "2027-02-03", phrase: "the 3rd of Feb" });
      expect(suggestDueDate("on the 3rd", MONDAY)).toEqual({ date: "2027-01-03", phrase: "the 3rd" });
    });
  });

  it("is case-insensitive and returns the phrase exactly as written", () => {
    expect(suggestDueDate("SEND DECK BY FRI", MONDAY)).toEqual({ date: "2026-12-25", phrase: "FRI" });
    expect(suggestDueDate("Send it TOMORROW", MONDAY)).toEqual({ date: "2026-12-22", phrase: "TOMORROW" });
    expect(suggestDueDate("Next  Friday works", MONDAY)).toEqual({ date: "2027-01-01", phrase: "Next  Friday" });
    expect(suggestDueDate("JAN 15", MONDAY)).toEqual({ date: "2027-01-15", phrase: "JAN 15" });
    expect(suggestDueDate("By The 15TH", MONDAY)).toEqual({ date: "2027-01-15", phrase: "The 15TH" });
    expect(suggestDueDate("In Two Weeks", MONDAY)).toEqual({ date: "2027-01-04", phrase: "In Two Weeks" });
    expect(suggestDueDate("EOW", MONDAY)).toEqual({ date: "2026-12-25", phrase: "EOW" });
  });

  it("returns the matched words as the phrase", () => {
    expect(phrase("send deck Friday")).toBe("Friday");
    expect(phrase("by fri")).toBe("fri");
    expect(phrase("this fri")).toBe("fri");
    expect(phrase("send the memo in 2 weeks")).toBe("in 2 weeks");
    expect(phrase("by 12/24")).toBe("12/24");
    expect(phrase("due by the 15th")).toBe("the 15th");
    expect(phrase("wrap up by end of the month")).toBe("end of the month");
    expect(phrase("Dec. 24")).toBe("Dec. 24");
  });

  it("keeps weekdays and weeks straight from every day of the week", () => {
    const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
    for (let i = 0; i < 7; i++) {
      const today = addDays(MONDAY, i);
      const nextWeek = date("next week", today)!;
      expect([weekIndex(nextWeek) - weekIndex(today), weekday(nextWeek)]).toEqual([1, 5]);
      const thisWeek = date("this week", today)!;
      expect(weekIndex(thisWeek)).toBe(weekIndex(today));
      expect(thisWeek).toBe(i < 4 ? FRIDAY : today);
      names.forEach((name, n) => {
        const coming = date(name, today)!;
        expect(weekday(coming)).toBe(n);
        expect(coming >= today && coming <= addDays(today, 6), `${name} on ${today} gave ${coming}`).toBe(true);
        const next = date(`next ${name}`, today)!;
        expect([weekIndex(next) - weekIndex(today), weekday(next)]).toEqual([1, n]);
      });
    }
  });

  it("never returns a day before today, on any day of the year", () => {
    const texts = [
      "today", "tomorrow", "in 3 days", "in 12 months", "next week", "this week", "eow", "eom", "next month", "next Monday", "next Sunday",
      "Monday", "by wed", "Sunday", "31 Dec", "by 12/31", "by the 1st", "by the 29th", "by the 31st",
      "a week from today", "the day after tomorrow", "the 1st of next month", "Friday the 13th",
    ];
    // A month and day: this year's while it is still to come, next year's only within 120 days, else no day.
    const monthDays: [string, number, number][] = [["Jan 1", 1, 1], ["Feb 29", 2, 29], ["by 2/28", 2, 28], ["Friday, Jan 15", 1, 15], ["15th of March", 3, 15]];
    const real = (year: number, month: number, day: number) => {
      const d = new Date(Date.UTC(year, month - 1, day));
      return d.getUTCMonth() === month - 1 ? d.toISOString().slice(0, 10) : null;
    };
    for (let i = 0; i < 366; i++) {
      const today = addDays("2027-06-15", i);
      for (const text of texts) {
        const found = date(text, today)!;
        expect(found >= today && found <= addDays(today, 366), `${text} on ${today} gave ${found}`).toBe(true);
      }
      for (const [text, month, day] of monthDays) {
        const year = Number(today.slice(0, 4));
        const [thisYear, nextYear] = [real(year, month, day), real(year + 1, month, day)];
        const expected = thisYear && thisYear >= today ? thisYear : nextYear && nextYear <= addDays(today, 120) ? nextYear : null;
        expect(date(text, today), `${text} on ${today}`).toBe(expected);
      }
    }
  });
});

describe("dueDateHint", () => {
  it("names the day and the words it came from", () => {
    expect(dueDateHint({ date: "2026-12-25", phrase: "Friday" })).toBe("Due Fri, Dec 25 (from 'Friday')");
    expect(dueDateHint({ date: "2027-01-04", phrase: "in 2 weeks" })).toBe("Due Mon, Jan 4 (from 'in 2 weeks')");
    // The year shows only when the date is a year or more after the day the words were said.
    expect(dueDateHint({ date: "2027-01-04", phrase: "in 2 weeks" }, "2026-12-21")).toBe("Due Mon, Jan 4 (from 'in 2 weeks')");
    expect(dueDateHint({ date: "2027-12-20", phrase: "Dec 20" }, "2026-12-21")).toBe("Due Mon, Dec 20 (from 'Dec 20')");
    expect(dueDateHint({ date: "2028-01-15", phrase: "Jan 15" }, "2026-12-21")).toBe("Due Sat, Jan 15, 2028 (from 'Jan 15')");
  });
});
