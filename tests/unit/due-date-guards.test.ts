import { describe, expect, it } from "vitest";
import { suggestDueDate } from "@/domain/due-dates";

/**
 * Spec 0005 §4: the reader never invents a date. Most dates in a promise are
 * reference dates (quarter-end financials, an email, a meeting), and a wrong
 * date hides both the promise and the person, so in doubt it reads nothing.
 * The sentences are the ones a review of the first reader got wrong.
 */

const MONDAY = "2026-12-21";

const date = (text: string, today = MONDAY) => suggestDueDate(text, today)?.date ?? null;
const read = (text: string, today = MONDAY) => suggestDueDate(text, today);

describe("a month and day that describe something are not a deadline", () => {
  it.each([
    "Met Sam, I owe him the Sep 30 financials",
    "Send the Sep 30 financials",
    "remind me to reply to Rosa's Dec 14 email",
    "Reply to her Dec 14 email",
    "Send the June 30 valuation",
    "Send notes from the Dec 20 meeting",
    "I told Dana I'd send her the photos from the Dec 12 dinner",
    "Send photos from the Dec 12 dinner",
    "Follow up on the Nov 30 term sheet",
    "Share the Q3 update (Sep 30)",
    "call with Dana, I'll send her the notes from our Dec 3 meeting",
    "Send her the notes from our Dec 3 meeting",
    "Share the Oct 15 board deck",
    "Send her the Nov 12 deck",
    "Send the summary of the December 10 call",
    "numbers as of March 31",
    "since Dec 1 no word; nudge",
    "targeting a Dec 26 final close",
  ])("%j has no date", (text) => {
    expect(date(text)).toBeNull();
  });

  it("a deadline typed a few days late is not next year's", () => {
    expect(date("Send it by 12/18")).toBeNull();
    expect(date("send the memo by Dec 20")).toBeNull();
    expect(date("Friday 12/18")).toBeNull();
  });

  it.each(["the", "a", "an", "from", "since", "of", "about", "dated", "last", "her", "his", "their", "our", "my"])("a month then a day is skipped directly after %j", (word) => {
    expect(date("Jan 15")).toBe("2027-01-15");
    expect(date(`${word} Jan 15`)).toBeNull();
    expect(date(`the memo ${word.toUpperCase()} jan 15th`)).toBeNull();
  });

  it("and after a possessive, even when the date is still to come", () => {
    expect(date("Rosa's Jan 15 email")).toBeNull();
    expect(date("Rosa’s Jan 15 email")).toBeNull();
    // Typed in March, Dec 31 is this year's: only the word before it says it is the financials' date.
    expect(date("send the Dec 31 financials", "2027-03-10")).toBeNull();
    expect(date("send the financials by Dec 31", "2027-03-10")).toBe("2027-12-31");
  });

  it("a skipped date does not hide a deadline elsewhere", () => {
    expect(read("Send the Dec 12 deck by Friday")).toEqual({ date: "2026-12-25", phrase: "Friday" });
    expect(read("reply to her Dec 14 email by Jan 5")).toEqual({ date: "2027-01-05", phrase: "Jan 5" });
    expect(read("the Sep 30 financials, due the 15th of January")).toEqual({ date: "2027-01-15", phrase: "the 15th of January" });
  });

  it("the day before the month keeps its own rule", () => {
    expect(date("by the 15th of January")).toBe("2027-01-15");
    // Out of reach, it is not cut down to "the 15th" of the coming month.
    expect(date("wire by the 15th of June")).toBeNull();
    expect(date("by the 31st of June")).toBeNull();
  });
});

describe("today, tonight and tomorrow as a reference", () => {
  it.each([
    "Send notes from today's meeting",
    "notes from today's meeting",
    "Send notes from today's call",
    "Send the recap of today's call",
    "Recap of tonight's dinner",
    "Send the photos from tonight",
    "Send the photos from tomorrow's event",
    "Share notes from tomorrow's prep",
    "follow up on what we discussed today",
    "send the intro she asked for earlier today",
    "as of today the round is open; send the docs",
    "today’s numbers",
  ])("%j has no date", (text) => {
    expect(date(text)).toBeNull();
  });

  it.each(["from", "of", "about", "since"])("are skipped directly after %j", (word) => {
    for (const day of ["today", "tonight", "tomorrow", "tmrw"]) expect(date(`${word} ${day}`)).toBeNull();
  });

  it("a bare today or tonight gives way to any other day in the text", () => {
    expect(read("Great meeting today, send the deck by Friday")).toEqual({ date: "2026-12-25", phrase: "Friday" });
    expect(read("following today's call, send the model by Wednesday")).toEqual({ date: "2026-12-23", phrase: "Wednesday" });
    expect(read("not today, send next week")).toEqual({ date: "2027-01-01", phrase: "next week" });
    expect(read("dinner tonight; send the memo tomorrow")).toEqual({ date: "2026-12-22", phrase: "tomorrow" });
    expect(read("send the deck today, the model Friday")).toEqual({ date: "2026-12-25", phrase: "Friday" });
  });

  it("and is the day when it is the only one", () => {
    expect(read("call her tonight after 6")).toEqual({ date: MONDAY, phrase: "tonight" });
    expect(read("Thank her for the intro tonight")).toEqual({ date: MONDAY, phrase: "tonight" });
    expect(date("send the memo tonight")).toBe(MONDAY);
    expect(date("call her back today")).toBe(MONDAY);
    expect(date("for tonight")).toBe(MONDAY);
  });

  it.each(["by", "before", "until", "till", "due"])("directly after %j, today is the deadline whatever else is named", (word) => {
    expect(read(`send it ${word} today, the rest Friday`)).toEqual({ date: MONDAY, phrase: "today" });
    expect(read(`${word} tonight or Friday`)).toEqual({ date: MONDAY, phrase: "tonight" });
  });

  it("EOD and tomorrow stay deadlines of their own", () => {
    expect(date("at EOD")).toBe(MONDAY);
    expect(date("for EOD")).toBe(MONDAY);
    expect(read("send by end of day, the model Friday")).toEqual({ date: MONDAY, phrase: "end of day" });
    expect(date("prep for tomorrow")).toBe("2026-12-22");
    expect(read("Send the deck tomorrow")).toEqual({ date: "2026-12-22", phrase: "tomorrow" });
  });
});

describe("a weekday followed by the date it names", () => {
  it.each([
    ["Send the deck by Friday, Jan 15", "2027-01-15", "Friday, Jan 15"],
    ["send docs by Friday, Jan 15", "2027-01-15", "Friday, Jan 15"],
    ["by Mon Jan 4", "2027-01-04", "Mon Jan 4"],
    ["Mon Jan 4", "2027-01-04", "Mon Jan 4"],
    ["by Fri, Jan 15", "2027-01-15", "Fri, Jan 15"],
    ["Wednesday, March 3rd", "2027-03-03", "Wednesday, March 3rd"],
    ["Friday 15 January", "2027-01-15", "Friday 15 January"],
    ["by Friday 5 March", "2027-03-05", "Friday 5 March"],
    ["by EOD Friday 5 March", "2027-03-05", "EOD Friday 5 March"],
    ["Friday, the 15th of January", "2027-01-15", "Friday, the 15th of January"],
    ["Thursday 2/11 dinner", "2027-02-11", "Thursday 2/11"],
    ["by Friday 1/15", "2027-01-15", "Friday 1/15"],
    ["on Tuesday the 5th", "2027-01-05", "Tuesday the 5th"],
    ["due Friday the 15th", "2027-01-15", "Friday the 15th"],
    ["by EOD Friday, Jan 15", "2027-01-15", "EOD Friday, Jan 15"],
    ["next Friday, Jan 15", "2027-01-15", "next Friday, Jan 15"],
  ])("%j is %s, read from %j", (text, expected, words) => {
    expect(read(text)).toEqual({ date: expected, phrase: words });
  });

  it("the date is the day, even when the weekday disagrees or the date comes first", () => {
    expect(date("by Monday, Jan 15")).toBe("2027-01-15");
    expect(read("Jan 15 (Friday)")).toEqual({ date: "2027-01-15", phrase: "Jan 15" });
  });

  it("a weekday before the Nth of next month is that day of next month", () => {
    // On Wednesday Dec 2, "Friday the 5th" alone would be this Saturday.
    expect(read("Friday the 5th of next month", "2026-12-02")).toEqual({ date: "2027-01-05", phrase: "Friday the 5th of next month" });
    expect(read("by EOD Tuesday, the 5th of next month", "2026-12-02")).toEqual({ date: "2027-01-05", phrase: "EOD Tuesday, the 5th of next month" });
    expect(date("Friday the 31st of next month", "2027-01-15")).toBeNull();
  });

  it("when the date cannot be read, the weekday is not read in its place", () => {
    expect(date("by Friday 5 May")).toBeNull();
    expect(date("notes from the call on Friday, Dec 18")).toBeNull();
    expect(date("by Friday, Jun 18")).toBeNull();
    expect(date("by Friday, Feb 30")).toBeNull();
    expect(date("Friday the 32nd")).toBeNull();
  });

  it("a weekday and a date said apart are still two phrases", () => {
    expect(read("the deck from Friday, send by Thursday")).toEqual({ date: "2026-12-24", phrase: "Thursday" });
    expect(read("by Friday or Jan 15")).toEqual({ date: "2026-12-25", phrase: "Friday" });
  });
});

describe("longer phrases are read whole or not at all", () => {
  it.each([
    ["Check in a week from today", "2026-12-28", "a week from today"],
    ["a week from today", "2026-12-28", "a week from today"],
    ["two weeks from today", "2027-01-04", "two weeks from today"],
    ["check back 30 days from today", "2027-01-20", "30 days from today"],
    ["two weeks from now", "2027-01-04", "two weeks from now"],
    ["a month from now", "2027-01-20", "a month from now"],
    ["a week from tomorrow", "2026-12-29", "a week from tomorrow"],
    ["three weeks from tomorrow", "2027-01-12", "three weeks from tomorrow"],
    ["Call back the day after tomorrow", "2026-12-23", "the day after tomorrow"],
    ["send deck day after tomorrow", "2026-12-23", "day after tomorrow"],
    ["send by EOD Friday next week", "2027-01-01", "EOD Friday next week"],
    ["by end of day Friday next week", "2027-01-01", "end of day Friday next week"],
    ["by EOD Monday next week", "2026-12-28", "EOD Monday next week"],
    ["the 1st of next month", "2027-01-01", "the 1st of next month"],
    ["on the 5th of next month", "2027-01-05", "the 5th of next month"],
  ])("%j is %s, read from %j", (text, expected, words) => {
    expect(read(text)).toEqual({ date: expected, phrase: words });
  });

  it("the Nth of next month is that day, or no day when the month has none", () => {
    expect(read("by the 15th of next month", "2026-12-05")).toEqual({ date: "2027-01-15", phrase: "the 15th of next month" });
    expect(date("the 31st of next month", "2027-01-15")).toBeNull();
    expect(date("the 28th of next month", "2027-01-31")).toBe("2027-02-28");
  });

  it("a span from today is not cut down to today when it is out of reach", () => {
    expect(date("400 days from today")).toBeNull();
    expect(date("1000 days from today")).toBeNull();
    expect(date("365 days from today")).toBe("2027-12-21");
  });

  it.each([
    "Monday or Tuesday next week",
    "Monday or Tuesday",
    "first Monday of January",
    "first Monday in February",
    "second Tuesday of next month",
    "last Friday of the month",
    "the Friday after next",
    "the Friday after Thanksgiving",
    "circle back the Monday after New Year's",
    "the Tuesday before the board meeting",
    "a week from Friday",
    "a week from this Friday",
    "a week on Monday",
    "2 weeks from Monday",
    "Friday week",
    "the week after next",
    "end of the week after next",
    "not this week, the week after",
    "early next week",
    "early next month",
    "start of next month",
    "beginning of next week",
    "earlier this week we agreed on terms; send the redline",
    "follow up on Friday last week",
  ])("%j moves the day in a way no rule reads: no date", (text) => {
    expect(date(text)).toBeNull();
  });

  it("what is hidden does not hide a deadline elsewhere", () => {
    expect(read("Monday or Tuesday is fine, but send the deck by Thursday")).toEqual({ date: "2026-12-24", phrase: "Thursday" });
    expect(read("not the Friday after next: by Jan 8")).toEqual({ date: "2027-01-08", phrase: "Jan 8" });
  });

  it("the words on either side of a hidden span do not join up", () => {
    // "by" and "the 5th" are not next to each other.
    expect(date("send by Monday or Tuesday the 5th")).toBeNull();
  });
});

describe("a weekday that looks back, labels something or is part of a name", () => {
  it.each([
    "Send notes from our Tuesday call",
    "notes from our Tuesday call",
    "Send notes from the Tuesday call",
    "Recap of the Monday meeting",
    "send recap of Monday meeting",
    "notes from the Thursday dinner",
    "send the Friday call recap",
    "on the Friday call he asked for the model",
    "send the deck we discussed Thursday",
    "as discussed Monday, send the term sheet",
    "met Tuesday, promised an intro to Lena",
    "send photos from this past Saturday",
    "notes from Monday",
    "notes from last Tuesday",
    "deck from Friday's meeting",
    "Intro to the Monday.com CFO",
    "ask about his Monday.com investment",
    "Send Black Friday numbers",
    "send the Black Friday deck",
    "get tickets for Super Bowl Sunday",
    "follow up on Sun Valley intro",
    "Follow up on Sun Li's intro",
    "stand by Sun Microsystems thesis",
    "Send the Sunday Times article",
    "intro to Tuesday Capital",
    "forward the Friday Ventures memo",
    "ask about the Saturday Night Live sketch",
  ])("%j has no date", (text) => {
    expect(date(text)).toBeNull();
  });

  it.each(["discussed", "mentioned", "met", "spoke", "talked", "called", "emailed", "saw", "earlier", "not", "past"])("a weekday is skipped directly after %j", (word) => {
    expect(date(`${word} Friday`)).toBeNull();
  });

  it.each(["the", "our", "my", "his", "her", "their", "that"])("one determiner may stand between: from %s Friday", (word) => {
    expect(date(`notes from ${word} Friday`)).toBeNull();
    expect(date(`the recap of ${word} Tuesday`)).toBeNull();
  });

  it.each(["call", "calls", "meeting", "dinner", "lunch", "coffee", "session", "sync", "update", "recap", "numbers"])("a weekday before %j labels it", (noun) => {
    expect(date(`the Friday ${noun}`)).toBeNull();
  });

  it("a plain deadline is still read", () => {
    expect(date("call Dana Friday")).toBe("2026-12-25");
    expect(date("Friday or tomorrow")).toBe("2026-12-25");
    expect(date("lunch Thursday noon")).toBe("2026-12-24");
    expect(date("Tuesday at 3pm call")).toBe("2026-12-22");
    expect(date("by the Friday")).toBe("2026-12-25");
    expect(date("by the fri")).toBeNull();
    // Text in capitals names nothing, and a month after the weekday is a date, not a name.
    expect(date("SEND DECK FRIDAY MORNING")).toBe("2026-12-25");
    expect(date("send Friday EOD")).toBe("2026-12-25");
    expect(read("call Friday Jan 15")).toEqual({ date: "2027-01-15", phrase: "Friday Jan 15" });
    // A label does not hide the deadline after it.
    expect(read("notes from our Tuesday call, send by Thursday")).toEqual({ date: "2026-12-24", phrase: "Thursday" });
  });
});

describe("numbers that are not days", () => {
  it.each([
    "Wants to commit before the 1st close",
    "Commit before the 1st close",
    "Send docs before the 1st close",
    "Invest by the 2nd close",
    "send docs before the 2nd meeting",
    "follow up on the 2nd tranche",
    "decide by the 3rd quarter",
    "meet on the 3rd floor",
    "Follow up on the 15th floor lease",
    "get back to him on the 1st point",
    "congratulate on the 10th anniversary",
    "the 2nd close",
    "at the 1st close",
    "Follow up on 2/3 of the LPs",
    "by 1/2 of the round",
    "by 1/2%",
    "on 3/4x coverage",
  ])("%j has no date", (text) => {
    expect(date(text)).toBeNull();
  });

  it.each(["close", "closing", "floor", "quarter", "tranche", "round", "meeting", "call", "draft", "version", "time", "half", "week", "month", "year"])("the Nth %s is not a day of the month", (noun) => {
    expect(date(`by the 2nd ${noun}`)).toBeNull();
  });

  it("the Nth and m/d are still read after by, on, before, due, until", () => {
    expect(read("by the 15th so they can review")).toEqual({ date: "2027-01-15", phrase: "the 15th" });
    expect(read("by the 2nd, close the round")).toEqual({ date: "2027-01-02", phrase: "the 2nd" });
    expect(read("on 2/20")).toEqual({ date: "2027-02-20", phrase: "2/20" });
    expect(date("by 1/15 or sooner")).toBe("2027-01-15");
  });

  it.each([
    "Fund 3 may close in Q1; ask for allocation",
    "all 5 may be interested, follow up",
    "top 10 may need a nudge",
    "Those 2 may co-invest; ask them",
    "Fund 2 march on",
    "intro the 2 March founders",
    "send deck 2 May",
    "1 of June's portfolio CEOs",
    "give June 2 weeks to decide",
    "give May 10 days to review",
    "call Jan 3 times if needed",
    "Call April 3 times until she picks up",
    "send May 5 copies of the deck",
    "raise in May 20% up",
    "June 3:30pm slot",
    "catch up in March. 2 intros owed",
    "March 3pm call",
    "May 2027 close",
    "may send the memo",
    "Series A may 10x",
    // Read from New Year's Day, when every month is still to come, so only the words keep these out.
  ])("%j has no date", (text) => {
    expect(date(text, "2027-01-01")).toBeNull();
  });

  it("before may and march the day needs an ordinal or 'of'", () => {
    const NEW_YEAR = "2027-01-01";
    expect(date("2nd May", NEW_YEAR)).toBe("2027-05-02");
    expect(date("2 of May", NEW_YEAR)).toBe("2027-05-02");
    expect(date("the 3rd of March", NEW_YEAR)).toBe("2027-03-03");
    expect(date("3 March", NEW_YEAR)).toBeNull();
    expect(date("3 mar", NEW_YEAR)).toBe("2027-03-03");
    expect(date("3 April", NEW_YEAR)).toBe("2027-04-03");
    expect(date("May 2", NEW_YEAR)).toBe("2027-05-02");
  });

  it("a full stop follows only an abbreviated month", () => {
    expect(date("by Jan. 15")).toBe("2027-01-15");
    expect(date("Dec. 24")).toBe("2026-12-24");
    expect(date("March. 2 intros owed", "2027-01-01")).toBeNull();
    expect(date("May. 5 of them", "2027-01-01")).toBeNull();
  });

  it.each([
    "Check in a week before the close",
    "pencil in a day",
    "pencil in a day to visit their office",
    "lock in a week for diligence",
    "fit in 2 days of reference calls",
    "invested in 3 day-care startups; send list",
    "in 3 day-care startups",
    "in 2-3 weeks",
  ])("%j is not a delay", (text) => {
    expect(date(text)).toBeNull();
  });

  it("a delay is still read", () => {
    expect(read("check in in 2 weeks")).toEqual({ date: "2027-01-04", phrase: "in 2 weeks" });
    expect(date("in 2 weeks' time")).toBe("2027-01-04");
    expect(date("ping again in a week.")).toBe("2026-12-28");
  });
});

describe("read from the day the conversation happened", () => {
  it("a coffee on Dec 10 logged on Dec 22: the promises are dated from Dec 10", () => {
    expect(date("Send the memo by Dec 15", "2026-12-10")).toBe("2026-12-15");
    expect(date("Send the deck by Monday", "2026-12-10")).toBe("2026-12-14");
    // Read from the day of logging, the first would have no date and the second a late one.
    expect(date("Send the memo by Dec 15", "2026-12-22")).toBeNull();
    expect(date("Send the deck by Monday", "2026-12-22")).toBe("2026-12-28");
  });
});

describe("what the reader still gets wrong (spec 0005 §4 names these limits)", () => {
  it.each([
    // A fraction and a date are written the same way after by and on.
    ["Push back on 2/20", "2027-02-20"],
    ["cut the ask by 1/3", "2027-01-03"],
    // EOD stays a deadline wherever it stands, and a bare today is read when nothing else is.
    ["send his EOD report template", MONDAY],
    ["send the deck we walked through today", MONDAY],
  ])("%j is read as %s", (text, wrong) => {
    expect(date(text)).toBe(wrong);
  });

  it("a count after a month that is also a name, when no listed word follows", () => {
    expect(date("ask April 2 questions about the fund", "2027-01-01")).toBe("2027-04-02");
  });

  it("spellings outside the spec are not read, which is the safe side", () => {
    for (const text of ["Send the model by Sept. 15", "sept 5", "by Weds", "by COB", "tmr", "by 15th", "by 12/24/2026", "by end of Friday"]) expect(date(text)).toBeNull();
    // Still the next month that has a 31st.
    expect(date("wire by the 31st", "2027-04-02")).toBe("2027-05-31");
  });
});
