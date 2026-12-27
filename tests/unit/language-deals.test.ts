import { describe, expect, it } from "vitest";
import { describePlan } from "@/domain/language/describe";
import { addDays } from "@/lib/time";
import { COMPANIES, deals, lines, NOT_MOVES, read, TODAY } from "./language-fixtures";

/** Companies and deals in a sentence (spec 0006 section 6). */

describe("the agreed examples (SS-14)", () => {
  it.each([
    [
      "Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March",
      ["New person: Jane Kim, CEO at Acme. Founder", "New company: Acme. Startup, Seed, fintech", "Paul Osei introduced you to Jane Kim, today", "Paul Osei sent you Acme", "Acme: in your deal flow at Tracking, check back Mon Mar 1"],
    ],
    [
      "Call with Ravi Menon, founder of Tidewell, raising $3M seed. Send him the memo Friday",
      ["New person: Ravi Menon, Founder at Tidewell", "New company: Tidewell. Startup, Seed, raising $3,000,000", "You promised: Send him the memo, due Fri Jan 1", "Tidewell: in your deal flow at Met"],
    ],
    ["Passed on Halcyon because the market is too small", ["Halcyon: Passed, was Met. Reason: the market is too small"]],
    ["Moving Petrel Freight to diligence", ["Petrel Freight: Diligence, was Met"]],
    ["Too early for Quillbase, check back in 3 months", ["Quillbase: Tracking, was New, check back Fri Mar 26"]],
    ["We invested in Corvid Security", ["Corvid Security: Invested, was Term sheet"]],
    ["Marlow Health is raising a $12M Series A", ["Marlow Health: Series A (was Seed), raising $12,000,000 (was $5,000,000)"]],
    ["Lunch with Maya Lind from Benchmark", ["New person: Maya Lind, Benchmark, in touch every month", "New company: Benchmark. Other", "Maya Lind: Lunch with Maya Lind from Benchmark. Meeting, today"]],
  ])("%s", (text, expected) => {
    expect(read(text).confident).toBe(true);
    expect(lines(text)).toEqual(expect.arrayContaining(expected));
  });

  it("keeps the check-back with the new company when whoever made the intro works somewhere on file", () => {
    const text = "Met Jane Kim, CEO of Acme, seed fintech, intro from Marcus; check back in March";
    expect(lines(text)).toEqual(expect.arrayContaining(["Marcus Webb sent you Acme", "Acme: in your deal flow at Tracking, check back Mon Mar 1"]));
    expect(read(text).items.filter((i) => i.kind === "reminder")).toEqual([]);
    const later = "Met Jane Kim, CEO of Acme, seed fintech. Marcus introduced us. Raising $2M. Too early";
    expect(deals(later)).toEqual([expect.objectContaining({ stage: "tracking" })]);
    expect(read(later).companies.map((c) => c.label)).toEqual(["Acme"]);
  });

  it("puts the owner's words beside the line they gave", () => {
    const text = "Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March";
    const shown = describePlan(read(text), TODAY, text);
    expect(shown.find((l) => l.text.startsWith("Acme:"))?.from).toBe("check back in March");
    expect(shown.find((l) => l.text === "Paul Osei sent you Acme")?.from).toBeUndefined();
  });

  it("never moves a company already backed by a phrase that names none", () => {
    expect(deals("Call with Marcus today. Too early")).toEqual([]);
    expect(lines("Call with Marcus today. Too early")).toContain("Didn't read: 'Too early'. Which company?");
  });

  it("starts no deal for lunch with someone at a bank", () => expect(deals("Lunch with Maya Lind from Benchmark")).toEqual([]));
});

describe("SS-15 what is not a move", () => {
  it.each(NOT_MOVES)("%s", (text) => expect(deals(text)).toEqual([]));
});

describe("SS-16 check back", () => {
  const on = (days: number) => {
    const [, m, d] = addDays(TODAY, days).split("-").map(Number);
    return `${["January", "February", "March"][m - 1]} ${d}`;
  };
  it("is a reminder 29 days out and Tracking 30 days out", () => {
    const people = [{ id: "ana", fullName: "Ana Vidal", preferredName: null, company: "Quillbase", companyId: "qb", lastInteractionAt: null }];
    expect(read(`Check back with Quillbase on ${on(29)}`, { people }).items).toEqual([expect.objectContaining({ kind: "reminder", dueOn: addDays(TODAY, 29) })]);
    expect(deals(`Check back with Quillbase on ${on(30)}`, { people })).toEqual([expect.objectContaining({ stage: "tracking", revisitOn: addDays(TODAY, 30) })]);
  });
  it("never parks a deal in diligence", () => {
    const people = [{ id: "ana", fullName: "Ana Vidal", preferredName: null, company: "Ramp", companyId: "ramp", lastInteractionAt: null }];
    expect(read("Check back with Ramp in March", { people }).items.map((i) => i.kind)).toEqual(["reminder"]);
  });
  it("marks the 90 days it assumes", () => {
    expect(deals("Tracking Petrel Freight")).toEqual([expect.objectContaining({ stage: "tracking", revisitOn: "2027-03-26", assumedDate: true })]);
    expect(read("Tracking Petrel Freight").confident).toBe(false);
  });
});

describe("SS-17 what is on file stands", () => {
  it("leaves a source, a sector and an employer alone", () => {
    expect(lines("Paul Osei sent me Marlow Health")).toEqual(["Dana Ruiz already sent you Marlow Health; I left that alone."]);
    expect(read("Halcyon is raising a $4M seed, fintech").items).toEqual([expect.objectContaining({ kind: "company", set: { round: "seed", raisingUsd: 4_000_000 } })]);
    const plan = read("Caught up with Dana at Petrel Freight yesterday");
    expect(plan.items.map((i) => i.kind)).toEqual(["interaction"]);
    expect(plan.warnings).toEqual([{ code: "left_alone", text: "Dana Ruiz is at Halcyon on file; I left that alone." }]);
  });
  it("never writes to an archived company", () => {
    expect(read("Passed on Oldstone").items).toEqual([]);
    expect(lines("Passed on Oldstone").join()).toContain("Oldstone is archived. Restore it first.");
  });
});

describe("which company", () => {
  it("asks about a near match, and reads again with the answer", () => {
    expect(lines("Passed on Quillbse")[0]).toBe("Did you mean Quillbase?");
    expect(deals("Passed on Quillbse", { companyChoices: { quillbse: "qb" } })).toEqual([expect.objectContaining({ stage: "passed", from: "new" })]);
  });
  it("reads only companies on file when nothing is capitalised", () => {
    expect(deals("passed on halcyon")).toHaveLength(1);
    expect(read("passed on tidewell").companies).toEqual([]);
  });
  it("means the one person there, asks among several, and says when there is no one", () => {
    expect(read("Call with Northwind today").people).toMatchObject([{ personId: "marcus" }]);
    expect(lines("Call with Halcyon today")[0]).toBe("Who at Halcyon?");
    expect(lines("Call with Petrel Freight today")).toEqual(["Didn't read: 'Call with Petrel Freight today'. Who at Petrel Freight?"]);
  });
  it("moves every company in a list", () => expect(deals("Passed on Halcyon and Petrel Freight")).toHaveLength(2));
  it("says nothing of a stage the deal already has", () => expect(deals("Moving Ramp to diligence")).toEqual([]));
  it("does not take a valuation for what they are raising", () => {
    const plan = read("Petrel Freight is raising $3M at $20M post", { companies: COMPANIES });
    expect(plan.items).toEqual([expect.objectContaining({ set: { raisingUsd: 3_000_000 } })]);
  });
});
