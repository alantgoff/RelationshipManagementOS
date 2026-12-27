import { describe, expect, it } from "vitest";
import { aboutEvery, every, everyWords } from "@/domain/phrases";

describe("wording helpers (spec 0005 §1)", () => {
  it.each([
    [1, "every few days"],
    [4, "every few days"],
    [5, "about every week"],
    [9, "about every week"],
    [10, "about every 2 weeks"],
    [17, "about every 2 weeks"],
    [18, "about every 3 weeks"],
    [24, "about every 3 weeks"],
    [25, "about every month"],
    [37, "about every month"],
    [38, "about every 6 weeks"],
    [52, "about every 6 weeks"],
    [53, "about every 2 months"],
    [75, "about every 2 months"],
    [76, "about every 3 months"],
    [105, "about every 3 months"],
    [106, "about every 4 months"],
    [150, "about every 4 months"],
    [151, "about every 6 months"],
    [400, "about every 6 months"],
  ])("aboutEvery(%i) is %j", (days, words) => {
    expect(aboutEvery(days)).toBe(words);
  });

  it.each([
    [7, "every week"],
    [14, "every 2 weeks"],
    [21, "every 3 weeks"],
    [30, "every month"],
    [45, "every 6 weeks"],
    [60, "every 2 months"],
    [90, "every 3 months"],
    [120, "every 4 months"],
    [180, "every 6 months"],
    [10, "every 10 days"],
    [365, "every 365 days"],
  ])("everyWords(%i) is %j", (days, words) => {
    expect(everyWords(days)).toBe(words);
  });

  it.each([
    [1, "every day"],
    [7, "every week"],
    [14, "every 2 weeks"],
    [21, "every 21 days"],
    [30, "every month"],
  ])("every(%i) is unchanged: %j", (days, words) => {
    expect(every(days)).toBe(words);
  });
});
