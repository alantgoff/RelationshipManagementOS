import { describe, expect, it } from "vitest";
import type { InteractionType } from "@/domain/enums";
import { HISTORY_LOOKBACK_DAYS, learnHistory, median, suggestedCadence, type Touch } from "@/domain/history";

const NOW = new Date("2026-09-24T15:00:00Z");
const NY = "America/New_York";
const LONG_AGO = new Date("2020-01-01T00:00:00Z");

const at = (iso: string, type: InteractionType = "call"): Touch => ({ at: new Date(iso), type });
const daysAgo = (n: number, type: InteractionType = "call"): Touch => ({ at: new Date(NOW.getTime() - n * 86_400_000), type });
/** One call on each listed day (days ago). */
const on = (...days: number[]) => days.map((n) => daysAgo(n));
/** Single-day conversations `gaps` apart, oldest gap first, the latest `last` days ago. */
function spaced(gaps: number[], last = 10): Touch[] {
  const days = [last];
  for (const g of [...gaps].reverse()) days.push(days[days.length - 1] + g);
  return on(...days);
}

const learn = (touches: Touch[], over: { recordEditedAt?: Date; lpStageSince?: Date | null } = {}, tz = "UTC", now = NOW) =>
  learnHistory({ touches, recordEditedAt: LONG_AGO, lpStageSince: null, ...over }, now, tz);
const rhythm = (touches: Touch[], tz = "UTC") => learn(touches, {}, tz).rhythm;

describe("learnHistory (spec 0005 §1)", () => {
  it("LS-1: 4 conversations give no rhythm, 5 regular ones do", () => {
    expect(learn(on(130, 100, 70, 40))).toEqual({ contactDays: 4, rhythm: null, gapsSinceEdit: 3, deepSinceStage: null, lastTalkAt: daysAgo(40).at });
    expect(learn(on(130, 100, 70, 40, 10))).toEqual({ contactDays: 5, rhythm: { days: 30, gaps: 4 }, gapsSinceEdit: 4, deepSinceStage: null, lastTalkAt: daysAgo(10).at });
  });

  it("the last talk is the latest conversation: not a note, nothing dated ahead, nothing older than the window", () => {
    expect(learn([...on(70, 40), daysAgo(3, "note")]).lastTalkAt).toEqual(daysAgo(40).at);
    expect(learn([...on(70, 40), daysAgo(-2)]).lastTalkAt).toEqual(daysAgo(40).at);
    expect(learn([daysAgo(5, "note")]).lastTalkAt).toBeNull();
    expect(learn(on(900)).lastTalkAt).toBeNull();
  });

  it("learns nothing from an empty log, and reads touches in any order", () => {
    expect(learn([])).toEqual({ contactDays: 0, rhythm: null, gapsSinceEdit: 0, deepSinceStage: null, lastTalkAt: null });
    expect(rhythm(on(70, 10, 130, 40, 100))).toEqual({ days: 30, gaps: 4 });
  });

  it("LS-1: days within 2 of the previous contact day merge into one episode", () => {
    // 132-130 and 98-96-94 are one exchange each; a gap runs from an episode's last day to the next one's first.
    const merged = learn(on(132, 130, 98, 96, 94, 64, 34, 4));
    expect(merged).toMatchObject({ contactDays: 8, rhythm: { days: 30, gaps: 4 } });
    // Two calls on one day are one contact day.
    expect(learn([...on(130, 100, 70, 40, 10), daysAgo(10, "email")])).toMatchObject({ contactDays: 5, rhythm: { days: 30, gaps: 4 } });
    // 2 days apart joins; 3 days apart is a gap of its own.
    expect(learn(on(132, 100, 70, 40, 10, 8))).toMatchObject({ contactDays: 6, rhythm: { days: 30, gaps: 4 } });
    expect(learn(on(132, 100, 70, 40, 10, 7))).toMatchObject({ contactDays: 6, rhythm: { days: 30, gaps: 5 } });
  });

  it("LS-1: gaps [20, 22, 19, 90] give 21 and [5, 40, 9, 80] give none", () => {
    expect(rhythm(spaced([20, 22, 19, 90]))).toEqual({ days: 21, gaps: 4 });
    expect(learn(spaced([5, 40, 9, 80]))).toMatchObject({ contactDays: 5, rhythm: null, gapsSinceEdit: 4 });
  });

  it("counts a gap as regular from exactly 0.6M to exactly 1.7M", () => {
    // M is 20 in all four; the 100 and the 5 are irregular, so the edge gap decides (3 of 4 needed).
    expect(rhythm(spaced([12, 20, 20, 100]))).toEqual({ days: 20, gaps: 4 });
    expect(rhythm(spaced([11, 20, 20, 100]))).toBeNull();
    expect(rhythm(spaced([34, 20, 20, 5]))).toEqual({ days: 20, gaps: 4 });
    expect(rhythm(spaced([35, 20, 20, 5]))).toBeNull();
  });

  it("needs ceil(0.6 n) regular gaps: 3 of 4, 3 of 5, 4 of 6", () => {
    expect(rhythm(spaced([30, 30, 30, 100]))).toEqual({ days: 30, gaps: 4 });
    expect(rhythm(spaced([30, 30, 100, 100]))).toBeNull(); // M 65: only the two 100s fit
    expect(rhythm(spaced([30, 30, 30, 100, 100]))).toEqual({ days: 30, gaps: 5 });
    expect(rhythm(spaced([5, 30, 30, 100, 100]))).toBeNull();
    expect(rhythm(spaced([30, 30, 30, 30, 100, 100]))).toEqual({ days: 30, gaps: 6 });
    expect(rhythm(spaced([30, 30, 30, 100, 100, 100]))).toBeNull(); // M 65: three fit, four needed
  });

  it("gives no rhythm to bursty logs: contact days more than twice the episodes", () => {
    expect(learn(on(131, 130, 101, 100, 71, 70, 41, 40, 11, 10))).toMatchObject({ contactDays: 10, rhythm: { days: 29, gaps: 4 } });
    expect(learn(on(132, 131, 130, 101, 100, 71, 70, 41, 40, 11, 10))).toMatchObject({ contactDays: 11, rhythm: null });
  });

  it("gives no rhythm when the first and last contact day are under 56 days apart", () => {
    expect(rhythm(on(62, 49, 36, 23, 10))).toBeNull(); // 52 days
    expect(rhythm(on(65, 52, 38, 24, 10))).toBeNull(); // 55 days
    expect(rhythm(on(66, 52, 38, 24, 10))).toEqual({ days: 14, gaps: 4 }); // 56 days
    // Depth is measured inside the 540-day window: the call 590 days ago closes a used gap but adds no depth.
    expect(learn(on(590, 40, 30, 20, 10))).toMatchObject({ contactDays: 5, rhythm: null, gapsSinceEdit: 4 });
  });

  it("LS-1: notes are not conversations; every other type is", () => {
    expect(learn([...on(130, 100, 70, 40), daysAgo(10, "note")])).toMatchObject({ contactDays: 4, rhythm: null });
    expect(learn([daysAgo(10, "note"), daysAgo(40, "note")]).contactDays).toBe(0);
    const types: InteractionType[] = ["meeting", "email", "message", "intro", "event"];
    expect(rhythm(types.map((type, i) => daysAgo(10 + 30 * i, type)))).toEqual({ days: 30, gaps: 4 });
  });

  it("LS-1: future touches are ignored; later today is today", () => {
    expect(learn([...on(130, 100, 70, 40), daysAgo(-1)])).toMatchObject({ contactDays: 4, rhythm: null });
    expect(learn([...on(120, 90, 60, 30), at("2026-09-24T23:00:00Z")])).toMatchObject({ contactDays: 5, rhythm: { days: 30, gaps: 4 } });
  });

  it("reads back 730 calendar days and no further", () => {
    expect(HISTORY_LOOKBACK_DAYS).toBe(730);
    expect(learn(on(730)).contactDays).toBe(1);
    expect(learn(on(731)).contactDays).toBe(0);
  });

  it("drops gaps whose later episode began more than 540 days ago", () => {
    // Gaps closing 650, 600 and 550 days ago are too old: three are left.
    expect(learn(on(700, 650, 600, 550, 500, 450, 400))).toMatchObject({ contactDays: 7, rhythm: null, gapsSinceEdit: 3 });
    // A gap closing exactly 540 days ago is used; the one closing 590 days ago is not.
    expect(rhythm(on(640, 590, 540, 490, 440, 390))).toEqual({ days: 50, gaps: 4 });
    expect(rhythm(on(641, 591, 541, 491, 441, 391))).toBeNull();
  });

  it("uses only the latest 6 gaps", () => {
    // All nine would give a median of 20; the latest six give (20 + 40) / 2.
    expect(learn(spaced([10, 10, 10, 40, 40, 40, 20, 20, 20]))).toMatchObject({ contactDays: 10, rhythm: { days: 30, gaps: 6 }, gapsSinceEdit: 6 });
  });

  it("LS-1: days follow the owner's timezone", () => {
    // 02:00Z on June 2 is still June 1 in New York: three days before June 4 there, two in UTC.
    const touches = [
      at("2026-03-01T15:00:00Z"),
      at("2026-04-01T15:00:00Z"),
      at("2026-05-01T15:00:00Z"),
      at("2026-06-02T02:00:00Z"),
      at("2026-06-04T12:00:00Z"),
      at("2026-07-04T15:00:00Z"),
    ];
    expect(learn(touches, {}, NY)).toMatchObject({ contactDays: 6, rhythm: { days: 30, gaps: 5 } }); // gaps 31, 30, 31, 3, 30
    expect(learn(touches, {}, "UTC")).toMatchObject({ contactDays: 6, rhythm: { days: 31, gaps: 4 } }); // gaps 31, 30, 32, 30

    // 02:30Z on the 25th is the evening of the 24th in New York, so 10:00Z on the 25th is tomorrow there.
    const lateEvening = new Date("2026-09-25T02:30:00Z");
    expect(learn([at("2026-09-25T10:00:00Z")], {}, NY, lateEvening).contactDays).toBe(0);
    expect(learn([at("2026-09-25T10:00:00Z")], {}, "UTC", lateEvening).contactDays).toBe(1);
    expect(learn(touches, {}, "Not/AZone")).toEqual(learn(touches, {}, "UTC"));
  });

  it("gapsSinceEdit counts used gaps that closed after the calendar day of the edit", () => {
    const touches = on(130, 100, 70, 40, 10); // 70 days ago is 2026-07-16, 15:00Z
    const since = (recordEditedAt: Date, tz = "UTC") => learn(touches, { recordEditedAt }, tz).gapsSinceEdit;
    expect(since(LONG_AGO)).toBe(4);
    // Edited earlier on the day of the call: that gap does not count, though the call came later.
    expect(since(new Date("2026-07-16T02:00:00Z"))).toBe(2);
    // Edited the evening before, under 24 hours earlier: it does.
    expect(since(new Date("2026-07-15T23:00:00Z"))).toBe(3);
    // 02:00Z on the 16th is the 15th in New York.
    expect(since(new Date("2026-07-16T02:00:00Z"), NY)).toBe(3);
    expect(since(NOW)).toBe(0);
    expect(learn(touches, { recordEditedAt: NOW }).rhythm).toEqual({ days: 30, gaps: 4 });
  });

  it("deepSinceStage counts only meetings and calls strictly after the stage day and returns the latest one", () => {
    const lpStageSince = new Date("2026-08-05T09:00:00Z"); // 50 days ago
    const touches = [
      daysAgo(20, "meeting"),
      daysAgo(50, "meeting"), // the stage day itself, later that day
      daysAgo(40, "email"),
      daysAgo(30, "call"),
      daysAgo(15, "event"),
      daysAgo(12, "note"),
      daysAgo(60, "call"), // before the stage
      daysAgo(-1, "meeting"), // tomorrow
    ];
    expect(learn(touches, { lpStageSince }).deepSinceStage).toEqual({ count: 2, lastAt: daysAgo(20).at });
    expect(learn(touches, { lpStageSince: null }).deepSinceStage).toBeNull();
    expect(learn([daysAgo(50, "meeting"), daysAgo(40, "email")], { lpStageSince }).deepSinceStage).toBeNull();
    expect(learn([daysAgo(0, "call")], { lpStageSince }).deepSinceStage).toEqual({ count: 1, lastAt: NOW });

    // 02:00Z on July 16 is July 15 in New York, so a call at 15:00Z on the 16th is the day after there.
    const call = at("2026-07-16T15:00:00Z");
    const stage = { lpStageSince: new Date("2026-07-16T02:00:00Z") };
    expect(learn([call], stage, NY).deepSinceStage).toEqual({ count: 1, lastAt: call.at });
    expect(learn([call], stage, "UTC").deepSinceStage).toBeNull();
  });
});

describe("median", () => {
  it("takes the middle, or the mean of the middle two with a half rounding up", () => {
    expect(median([])).toBe(0);
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2])).toBe(2); // 1.5
    expect(median([1, 4])).toBe(3); // 2.5
    expect(median([2, 4])).toBe(3);
    expect(median([20, 22, 19, 90])).toBe(21);
    expect(median([5, 40, 9, 80])).toBe(25); // 24.5
    expect(median([4, 5, 3, 6, 4, 5, 4])).toBe(4);
  });

  it("leaves its input alone", () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe("suggestedCadence", () => {
  it("picks the smallest ladder value at or above 0.8 of the rhythm", () => {
    expect(suggestedCadence(45, true)).toBe(45);
    expect(suggestedCadence(56, true)).toBe(45);
    expect(suggestedCadence(57, true)).toBe(60);
    expect(suggestedCadence(40, false)).toBe(60);
    expect(suggestedCadence(120, false)).toBeNull();
    expect(suggestedCadence(300, true)).toBeNull();
  });

  it("walks the custom ladder", () => {
    expect(suggestedCadence(3, true)).toBe(7);
    expect(suggestedCadence(17, true)).toBe(14);
    expect(suggestedCadence(18, true)).toBe(21);
    expect(suggestedCadence(26, true)).toBe(21);
    expect(suggestedCadence(37, true)).toBe(30);
    expect(suggestedCadence(75, true)).toBe(60); // 0.8 x 75 is exactly 60
    expect(suggestedCadence(76, true)).toBe(90);
    expect(suggestedCadence(150, true)).toBe(120);
    expect(suggestedCadence(151, true)).toBe(180);
    expect(suggestedCadence(225, true)).toBe(180);
    expect(suggestedCadence(226, true)).toBeNull();
  });

  it("offers only the four presets before custom schedules unlock", () => {
    expect(suggestedCadence(17, false)).toBe(14);
    expect(suggestedCadence(18, false)).toBe(30);
    expect(suggestedCadence(37, false)).toBe(30);
    expect(suggestedCadence(38, false)).toBe(60);
    expect(suggestedCadence(75, false)).toBe(60);
    expect(suggestedCadence(76, false)).toBe(90);
    expect(suggestedCadence(112, false)).toBe(90);
    expect(suggestedCadence(113, false)).toBeNull();
  });
});
