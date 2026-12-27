import { describe, expect, it } from "vitest";
import { filterChoices, viewRows, type Table } from "@/domain/table-view";

/** Spec 0009 section 2 (IN-4). */

const table: Table = {
  columns: [{ key: "name", label: "Name" }, { key: "stage", label: "Stage", filter: true }, { key: "roles", label: "Roles", filter: true }],
  sort: { key: "name", desc: false },
  rows: [
    { id: "1", cells: { name: { text: "Paul Reyes" }, stage: { text: "New", sort: 0 }, roles: { text: "Investor, Deal source", values: ["Investor", "Deal source"] } } },
    { id: "2", cells: { name: { text: "Ada Novak" }, stage: { text: "Diligence", sort: 2 } } },
    { id: "3", cells: { name: { text: "Leo Park" }, roles: { text: "Investor", values: ["Investor"] } } },
  ],
};
const ids = (o: Partial<Parameters<typeof viewRows>[1]>) => viewRows(table, { query: "", filters: {}, sort: table.sort, ...o }).map((r) => r.id);

describe("viewRows", () => {
  it("sorts either way by text or by rank, with the unknown always last", () => {
    expect(ids({})).toEqual(["2", "3", "1"]);
    expect(ids({ sort: { key: "stage", desc: false } })).toEqual(["1", "2", "3"]);
    expect(ids({ sort: { key: "stage", desc: true } })).toEqual(["2", "1", "3"]);
  });

  it("searches every column, for every word typed", () => {
    expect(ids({ query: "INVESTOR" })).toEqual(["3", "1"]);
    expect(ids({ query: "investor paul" })).toEqual(["1"]);
    expect(ids({ query: "nobody" })).toEqual([]);
  });

  it("filters by any ticked value in a column, and by every filtered column", () => {
    expect(ids({ filters: { roles: ["Deal source", "Investor"] } })).toEqual(["3", "1"]);
    expect(ids({ filters: { roles: ["Investor"], stage: ["New"] } })).toEqual(["1"]);
    expect(ids({ filters: { roles: [] } })).toHaveLength(3);
  });

  it("offers each value once, in the column's order", () => {
    expect(filterChoices(table, "stage")).toEqual(["New", "Diligence"]);
    expect(filterChoices(table, "roles")).toEqual(["Deal source", "Investor"]);
  });
});
