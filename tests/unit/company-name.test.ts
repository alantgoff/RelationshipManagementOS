import { describe, expect, it } from "vitest";
import { companyEdit, companyKey } from "@/lib/company-name";

/** What a company name typed on a person means for the company they are linked to (findings 11, 21 and 36). */
describe("companyEdit", () => {
  const owned = ["Halcyon", "Northwind", "Sun Dial"];

  it("the linked company's own name, spaces around it aside, changes nothing", () => {
    expect(companyEdit("Halcyon", "Halcyon", owned)).toEqual({ kind: "same" });
    expect(companyEdit("Halcyon", "  Halcyon ", owned)).toEqual({ kind: "same" });
  });

  it("a change of case or spacing alone is a correction of the name", () => {
    expect(companyEdit("Halcyon", "HALCYON", owned)).toEqual({ kind: "respell" });
    expect(companyEdit("Sun Dial", "Sundial", owned)).toEqual({ kind: "respell" });
    expect(companyEdit("Sun Dial", "sun  dial", owned)).toEqual({ kind: "respell" });
  });

  it("another company the owner has is a move there, named as that company spells itself", () => {
    expect(companyEdit("Halcyon", " northwind", owned)).toEqual({ kind: "existing", name: "Northwind" });
    // Even when only spacing tells the two apart, a company that exists is the one meant.
    expect(companyEdit("Sun Dial", "Sundial", [...owned, "Sundial"])).toEqual({ kind: "existing", name: "Sundial" });
  });

  it("a name no company holds could be a rename or a move, so it is neither until the owner says", () => {
    expect(companyEdit("Halcyon", "Halcyon AI", owned)).toEqual({ kind: "new" });
    expect(companyEdit("Halcyno", "Halcyon", ["Halcyno"])).toEqual({ kind: "new" });
  });

  it("names are told apart as the database tells them apart: trimmed, without case", () => {
    expect(companyKey("  HalCyon ")).toBe("halcyon");
  });
});
