import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ownerWords, UserError } from "@/server/user-error";

const failure = (schema: z.ZodType, value: unknown) => {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error("expected the value to be refused");
  return parsed.error;
};

describe("ownerWords", () => {
  it("shows what the app wrote for the owner", () => {
    expect(ownerWords(new UserError("You already have a company called Halcyon."))).toBe("You already have a company called Halcyon.");
  });

  it("shows a field's own message as it is", () => {
    const schema = z.object({ fullName: z.string().trim().min(1, "Name is required") });
    expect(ownerWords(failure(schema, { fullName: " " }))).toBe("Name is required");
  });

  it("leads the validator's own wording with the field it is about", () => {
    const schema = z.object({ cadenceDays: z.number().int().max(3650), nested: z.object({ raisingUsd: z.number() }) });
    expect(ownerWords(failure(schema, { cadenceDays: 9999, nested: { raisingUsd: 1 } }))).toMatch(/^Cadence days: Too big/);
    expect(ownerWords(failure(schema, { cadenceDays: 30, nested: { raisingUsd: "lots" } }))).toMatch(/^Raising usd: Invalid input/);
    // A list position is not a field name: the field the list belongs to is.
    expect(ownerWords(failure(z.object({ tags: z.array(z.string().max(3)) }), { tags: ["ok", "too long"] }))).toMatch(/^Tags: Too big/);
  });

  it("says nothing for a failure that is not the owner's to fix", () => {
    expect(ownerWords(new Error('duplicate key value violates unique constraint "companies_user_name_idx"'))).toBeNull();
    expect(ownerWords(new TypeError("x is not a function"))).toBeNull();
    expect(ownerWords("boom")).toBeNull();
    expect(ownerWords(undefined)).toBeNull();
  });
});
