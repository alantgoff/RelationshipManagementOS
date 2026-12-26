import { describe, expect, it } from "vitest";
import { capacityLine, learnCapacity, splitFocus, weekIndex, type Capacity } from "@/domain/capacity";
import { addDays } from "@/lib/time";

const NOW = new Date("2026-09-24T15:00:00Z"); // a Thursday; 11:00 in New York
const NY = "America/New_York";
const MONDAY = "2026-09-21"; // this week's
const LONG_AGO = new Date("2026-01-05T12:00:00Z");

type CapacityTouch = { personId: string; at: Date };
const touch = (personId: string, iso: string): CapacityTouch => ({ personId, at: new Date(iso) });
/** `counts[i]` people reached on the Wednesday of each week, oldest first, the last entry being last week. */
function weeks(counts: number[]): CapacityTouch[] {
  return counts.flatMap((n, i) => {
    const wednesday = addDays(MONDAY, (i - counts.length) * 7 + 2);
    return Array.from({ length: n }, (_, p) => touch(`p${p}`, `${wednesday}T12:00:00Z`));
  });
}
const learn = (touches: CapacityTouch[], firstLoggedAt: Date | null = LONG_AGO, tz = "UTC", now = NOW) => learnCapacity(touches, firstLoggedAt, now, tz);

describe("weekIndex", () => {
  it("runs Monday to Sunday", () => {
    expect(weekIndex("2026-09-14")).toBe(weekIndex("2026-09-20"));
    expect(weekIndex("2026-09-21")).toBe(weekIndex("2026-09-20") + 1);
    expect(weekIndex("2026-09-27")).toBe(weekIndex("2026-09-21"));
    expect(weekIndex("2026-09-28")).toBe(weekIndex("2026-09-21") + 1);
  });
});

describe("learnCapacity (spec 0005 §3)", () => {
  it("LS-5: weeks [4, 5, 3, 6, 4, 0, 5, 4] give typical 4 and focus 5", () => {
    expect(learn(weeks([4, 5, 3, 6, 4, 0, 5, 4]))).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 0 });
  });

  it("LS-5: four active weeks give none, however busy", () => {
    expect(learn(weeks([0, 0, 0, 0, 5, 5, 5, 5]))).toBeNull();
    expect(learn([])).toBeNull();
  });

  it("needs 16 people across the active weeks: five weeks summing to 15 give none", () => {
    expect(learn(weeks([3, 3, 3, 3, 3, 0, 0, 0]))).toBeNull();
    expect(learn(weeks([4, 3, 3, 3, 3, 0, 0, 0]))).toEqual({ typical: 3, focusSize: 4, reachedThisWeek: 0 });
  });

  it("counts distinct people, not touches", () => {
    const fifteen = weeks([3, 3, 3, 3, 3, 0, 0, 0]);
    // Everyone again a day later: still 3 people a week.
    const again = fifteen.map((t) => ({ personId: t.personId, at: new Date(t.at.getTime() + 86_400_000) }));
    expect(learn([...fifteen, ...again])).toBeNull();
    expect(learn([...fifteen, ...again, touch("someone-new", `${addDays(MONDAY, -5)}T12:00:00Z`)])).toEqual({ typical: 3, focusSize: 4, reachedThisWeek: 0 });
  });

  it("takes the median of the active weeks, a half rounding up, and aims one past it, never below 3", () => {
    expect(learn(weeks([3, 4, 0, 3, 4, 0, 3, 4]))).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 0 }); // 3.5
    expect(learn(weeks([1, 1, 1, 1, 12, 0, 0, 0]))).toEqual({ typical: 1, focusSize: 3, reachedThisWeek: 0 });
    expect(learn(weeks([2, 2, 2, 5, 5, 0, 0, 0]))).toEqual({ typical: 2, focusSize: 3, reachedThisWeek: 0 });
    expect(learn(weeks([11, 11, 11, 11, 11, 0, 0, 0]))).toEqual({ typical: 11, focusSize: 12, reachedThisWeek: 0 });
    // The pace is not capped here: the cap is on what is left of the week (splitFocus).
    expect(learn(weeks([14, 14, 14, 14, 14, 0, 0, 0]))).toEqual({ typical: 14, focusSize: 15, reachedThisWeek: 0 });
  });

  it("measures only the 8 complete weeks before this one", () => {
    // A fifth busy week nine weeks back does not count.
    expect(learn(weeks([5, 0, 0, 0, 0, 5, 5, 5, 5]))).toBeNull();
    // Nor does this week.
    const thisWeek = Array.from({ length: 5 }, (_, p) => touch(`p${p}`, "2026-09-22T12:00:00Z"));
    expect(learn([...weeks([0, 0, 0, 0, 5, 5, 5, 5]), ...thisWeek])).toBeNull();
    expect(learn([...weeks([0, 0, 0, 5, 5, 5, 5, 5]), ...thisWeek])).toEqual({ typical: 5, focusSize: 6, reachedThisWeek: 5 });
  });

  it("counts the people reached this week, up to today", () => {
    const thisWeek = [
      touch("ana", "2026-09-21T09:00:00Z"),
      touch("ana", "2026-09-22T09:00:00Z"),
      touch("ben", "2026-09-23T09:00:00Z"),
      touch("cy", "2026-09-24T23:00:00Z"), // later today
      touch("dee", "2026-09-25T09:00:00Z"), // tomorrow
    ];
    expect(learn([...weeks([4, 5, 3, 6, 4, 0, 5, 4]), ...thisWeek])).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 3 });
  });

  it("is null until the first log is 35 calendar days old", () => {
    const busy = weeks([4, 5, 3, 6, 4, 0, 5, 4]);
    expect(learn(busy, null)).toBeNull();
    // Aug 20 is 35 days before Sep 24, even at 23:30 (under 35 x 24 hours ago).
    expect(learn(busy, new Date("2026-08-20T23:30:00Z"))).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 0 });
    expect(learn(busy, new Date("2026-08-21T00:30:00Z"))).toBeNull(); // 34 days
    // 02:00Z on Aug 21 is still Aug 20 in New York.
    expect(learn(busy, new Date("2026-08-21T02:00:00Z"), NY)).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 0 });
    expect(learn(busy, new Date("2026-08-21T02:00:00Z"), "UTC")).toBeNull();
    expect(learn(busy, new Date("2026-10-01T12:00:00Z"))).toBeNull();
  });

  it("Sunday 23:30 in New York belongs to the earlier week, and Monday starts a week", () => {
    const fourWeeks = weeks([0, 0, 0, 4, 4, 4, 4, 0]);
    // 03:30Z on Monday the 21st is Sunday the 20th, 23:30, in New York: last week's fifth active week.
    const sundayNight = touch("late", "2026-09-21T03:30:00Z");
    expect(learn([...fourWeeks, sundayNight], LONG_AGO, NY)).toEqual({ typical: 4, focusSize: 5, reachedThisWeek: 0 });
    expect(learn([...fourWeeks, sundayNight], LONG_AGO, "UTC")).toBeNull();
    // An hour later it is Monday there: this week, not last.
    const mondayMorning = touch("early", "2026-09-21T04:30:00Z");
    expect(learn([...fourWeeks, mondayMorning], LONG_AGO, NY)).toBeNull();
    // Together: last week grows to 5 people (median 5), this week has 1.
    expect(learn([...weeks([4, 5, 3, 6, 4, 0, 5, 4]), sundayNight, mondayMorning], LONG_AGO, NY)).toEqual({ typical: 5, focusSize: 6, reachedThisWeek: 1 });
  });
});

interface Row {
  id: string;
  must?: boolean;
  fresh?: boolean;
}
const cap = (over: Partial<Capacity> = {}): Capacity => ({ typical: 4, focusSize: 5, reachedThisWeek: 0, ...over });
/** "m…" rows are must-dos, "n…" rows have nothing logged. */
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id, must: id.startsWith("m"), fresh: id.startsWith("n") }));
function split(list: Row[], c = cap()) {
  const { focus, later } = splitFocus(
    list,
    (r) => !!r.must,
    (r) => !!r.fresh,
    c,
  );
  return { focus: focus.map((r) => r.id).join(" "), later: later.map((r) => r.id).join(" ") };
}

describe("splitFocus (spec 0005 §3)", () => {
  it("leads with focusSize rows, less the people already reached this week", () => {
    const eight = rows("a", "b", "c", "d", "e", "f", "g", "h");
    expect(split(eight)).toEqual({ focus: "a b c d e", later: "f g h" });
    expect(split(eight, cap({ reachedThisWeek: 2 }))).toEqual({ focus: "a b c", later: "d e f g h" });
  });

  it("never leads with fewer than 2, however far over capacity", () => {
    const eight = rows("a", "b", "c", "d", "e", "f", "g", "h");
    expect(split(eight, cap({ reachedThisWeek: 4 }))).toEqual({ focus: "a b", later: "c d e f g h" });
    expect(split(eight, cap({ reachedThisWeek: 5 }))).toEqual({ focus: "a b", later: "c d e f g h" });
    expect(split(eight, cap({ reachedThisWeek: 30 }))).toEqual({ focus: "a b", later: "c d e f g h" });
  });

  it("folds nothing when only one row would wait", () => {
    expect(split(rows("a", "b", "c", "d", "e", "f"))).toEqual({ focus: "a b c d e f", later: "" });
    expect(split(rows("a", "b", "c", "d", "e", "f", "g"))).toEqual({ focus: "a b c d e", later: "f g" });
    expect(split(rows("a", "b", "c"))).toEqual({ focus: "a b c", later: "" });
    expect(split(rows("a", "b", "c"), cap({ reachedThisWeek: 9 }))).toEqual({ focus: "a b c", later: "" });
    expect(split(rows("a"))).toEqual({ focus: "a", later: "" });
    expect(split([])).toEqual({ focus: "", later: "" });
  });

  it("LS-5: a must-do is never folded, even when must-dos exceed the places", () => {
    const over = cap({ reachedThisWeek: 9 }); // two places
    expect(split(rows("a", "m1", "m2", "m3", "b", "m4", "m5", "m6"), over)).toEqual({ focus: "m1 m2 m3 m4 m5 m6", later: "a b" });
    expect(split(rows("a", "b", "c", "m1", "m2", "m3"), over)).toEqual({ focus: "m1 m2 m3", later: "a b c" });
    expect(split(rows("m1", "m2", "m3", "m4", "m5", "m6", "m7", "a", "b"))).toEqual({ focus: "m1 m2 m3 m4 m5 m6 m7", later: "a b" });
    // The must-dos set k, so a lone other row is not left to wait by itself.
    expect(split(rows("m1", "m2", "m3", "m4", "m5", "m6", "m7", "a"), over)).toEqual({ focus: "m1 m2 m3 m4 m5 m6 m7 a", later: "" });
  });

  it("gives a low-ranked must-do a place ahead of better-ranked rows, keeping ranked order", () => {
    expect(split(rows("a", "b", "c", "d", "e", "f", "g", "m1"))).toEqual({ focus: "a b c d m1", later: "e f g" });
    expect(split(rows("a", "m1", "b", "c", "d", "e", "m2", "f"))).toEqual({ focus: "a m1 b c m2", later: "d e f" });
  });

  it("LS-5: new rows take at most max(1, floor(k / 3)) of the places", () => {
    // k 5: one new row.
    expect(split(rows("n1", "n2", "a", "n3", "b", "c", "d", "e"))).toEqual({ focus: "n1 a b c d", later: "n2 n3 e" });
    // k 6: two.
    expect(split(rows("n1", "n2", "n3", "a", "b", "c", "d", "e", "f"), cap({ focusSize: 6 }))).toEqual({ focus: "n1 n2 a b c d", later: "n3 e f" });
    // k 9: three.
    const twelve = rows("n1", "n2", "n3", "n4", "n5", "a", "b", "c", "d", "e", "f", "g");
    expect(split(twelve, cap({ focusSize: 9 }))).toEqual({ focus: "n1 n2 n3 a b c d e f", later: "n4 n5 g" });
    // k 2: still one.
    expect(split(rows("n1", "n2", "a", "b"), cap({ reachedThisWeek: 9 }))).toEqual({ focus: "n1 a", later: "n2 b" });
    // Must-dos count towards k but are not new rows.
    expect(split(rows("m1", "n1", "n2", "a", "b", "c", "d", "e"))).toEqual({ focus: "m1 n1 a b c", later: "n2 d e" });
  });

  it("gives new rows the places nobody else wants, so a list of new people is not left nearly empty", () => {
    expect(split(rows("n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"))).toEqual({ focus: "n1 n2 n3 n4 n5", later: "n6 n7 n8" });
    expect(split(rows("n1", "a", "n2", "n3", "n4", "n5", "n6"))).toEqual({ focus: "n1 a n2 n3 n4", later: "n5 n6" });
  });

  it("does not collapse when one more new person is added", () => {
    expect(split(rows("n1", "n2", "n3", "n4", "n5", "n6"))).toEqual({ focus: "n1 n2 n3 n4 n5 n6", later: "" });
    expect(split(rows("n1", "n2", "n3", "n4", "n5", "n6", "n7"))).toEqual({ focus: "n1 n2 n3 n4 n5", later: "n6 n7" });
  });

  it("sizes a busy owner's list from what is left of their week, capped at 12", () => {
    const many = rows(...Array.from({ length: 20 }, (_, i) => `r${i + 1}`));
    const lead = (reachedThisWeek: number) => split(many, cap({ typical: 16, focusSize: 17, reachedThisWeek })).focus.split(" ").length;
    expect(lead(0)).toBe(12);
    expect(lead(5)).toBe(12);
    // Ten reached of a usual sixteen: seven places left, not the floor of two.
    expect(lead(10)).toBe(7);
    expect(lead(15)).toBe(2);
    expect(lead(40)).toBe(2);
  });

  it("a must-do with nothing logged is a must-do, not a new row", () => {
    const list: Row[] = [{ id: "m1", must: true, fresh: true }, ...rows("n1", "a", "b", "c", "d", "e", "f")];
    expect(split(list)).toEqual({ focus: "m1 n1 a b c", later: "d e f" });
  });
});

describe("capacityLine (spec 0005 §3)", () => {
  it("below the usual pace: how many people a week, and where to start", () => {
    expect(capacityLine(cap({ reachedThisWeek: 1 }), 5, 3)).toBe("You usually reach about 4 people a week. Start with these 5; 3 more can wait.");
    expect(capacityLine(cap({ reachedThisWeek: 3 }), 2, 6)).toBe("You usually reach about 4 people a week. Start with these 2; 6 more can wait.");
  });

  it("at the usual pace: what still needs the owner", () => {
    expect(capacityLine(cap({ reachedThisWeek: 4 }), 2, 3)).toBe("You've reached 4 people this week, about your usual. 2 still need you; 3 more can wait.");
    expect(capacityLine(cap({ reachedThisWeek: 5 }), 2, 3)).toBe("You've reached 5 people this week, about your usual. 2 still need you; 3 more can wait.");
  });

  it("more than one past the usual pace: says so, with the usual number", () => {
    expect(capacityLine(cap({ reachedThisWeek: 6 }), 2, 3)).toBe("You've reached 6 people this week, more than your usual 4. 2 still need you; 3 more can wait.");
    expect(capacityLine(cap({ typical: 1, focusSize: 3, reachedThisWeek: 3 }), 2, 2)).toBe(
      "You've reached 3 people this week, more than your usual 1. 2 still need you; 2 more can wait.",
    );
  });

  it("keeps the singulars exact", () => {
    const slow = cap({ typical: 1, focusSize: 3 });
    expect(capacityLine(slow, 3, 4)).toBe("You usually reach about 1 person a week. Start with these 3; 4 more can wait.");
    expect(capacityLine(cap(), 1, 3)).toBe("You usually reach about 4 people a week. Start with this one; 3 more can wait.");
    expect(capacityLine({ ...slow, reachedThisWeek: 1 }, 2, 4)).toBe("You've reached 1 person this week, about your usual. 2 still need you; 4 more can wait.");
    expect(capacityLine(cap({ reachedThisWeek: 4 }), 1, 2)).toBe("You've reached 4 people this week, about your usual. 1 still needs you; 2 more can wait.");
    expect(capacityLine(cap({ reachedThisWeek: 6 }), 1, 1)).toBe("You've reached 6 people this week, more than your usual 4. 1 still needs you; 1 more can wait.");
  });
});
