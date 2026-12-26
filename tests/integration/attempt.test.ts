import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attempt } from "@/server/actions/attempt";
import { createCompany } from "@/server/actions/companies";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { NOT_SAVED } from "@/server/user-error";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * A production build strips the message from whatever a server action throws,
 * so pages call actions through `attempt`, which returns the words instead.
 */

beforeEach(async () => {
  actAs("test-user");
  await resetDb();
});
afterAll(teardownDb);

describe("attempt", () => {
  it("hands back what the action returned", async () => {
    const result = await attempt(createCompany, { name: "Halcyon", kind: "startup" });
    expect(result).toEqual({ ok: true, value: { id: expect.any(String) } });
  });

  it("hands back a refusal in the words written for the owner", async () => {
    await createCompany({ name: "Halcyon", kind: "startup" });
    expect(await attempt(createCompany, { name: "halcyon", kind: "startup" })).toEqual({ ok: false, error: "You already have a company called Halcyon." });
  });

  it("hands back what a field says is wrong with it", async () => {
    expect(await attempt(createPerson, { fullName: "  " })).toEqual({ ok: false, error: "Name is required" });
    expect(await attempt(updateSettings, { timezone: "Mars/Olympus", defaultCadences: {} })).toEqual({
      ok: false,
      error: "Unknown timezone; use an IANA name like America/New_York",
    });
  });

  it("keeps a failure that is not the owner's to itself, and logs it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = async (): Promise<number> => {
      throw new Error('relation "companies" does not exist');
    };
    expect(await attempt(broken)).toEqual({ ok: false, error: NOT_SAVED });
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("refuses anything that is not an action", async () => {
    expect(await attempt("createCompany" as unknown as () => Promise<void>)).toEqual({ ok: false, error: NOT_SAVED });
  });
});
