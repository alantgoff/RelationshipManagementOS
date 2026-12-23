import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { userSettings } from "@/db/schema";
import { attempt } from "@/server/actions/attempt";
import { adoptTimezone, updateSettings } from "@/server/actions/settings";
import { actAs, resetDb, teardownDb } from "./helpers";

const OWNER = "tz-owner";
const zone = async (userId = OWNER) => {
  const [row] = await getDb().select({ timezone: userSettings.timezone, chosen: userSettings.timezoneChosen }).from(userSettings).where(eq(userSettings.userId, userId));
  return row ?? null;
};

beforeEach(async () => {
  await resetDb();
  actAs(OWNER);
});
afterAll(teardownDb);

describe("adopting the browser's timezone (spec 0006 section 5)", () => {
  it("takes the browser's timezone for an owner who has never opened Settings", async () => {
    expect(await adoptTimezone("America/Los_Angeles")).toEqual({ adopted: true });
    expect(await zone()).toEqual({ timezone: "America/Los_Angeles", chosen: false });
  });

  it("follows the browser while nothing is chosen, and says so only when it changed", async () => {
    await adoptTimezone("America/Los_Angeles");
    expect(await adoptTimezone("America/Los_Angeles")).toEqual({ adopted: false });
    expect(await adoptTimezone("Europe/Berlin")).toEqual({ adopted: true });
    expect(await zone()).toEqual({ timezone: "Europe/Berlin", chosen: false });
  });

  it("never replaces a timezone the owner picked, UTC included", async () => {
    await updateSettings({ timezone: "UTC", defaultCadences: {} });
    expect(await zone()).toEqual({ timezone: "UTC", chosen: true });
    expect(await adoptTimezone("America/New_York")).toEqual({ adopted: false });
    expect(await zone()).toEqual({ timezone: "UTC", chosen: true });
  });

  it("keeps the owner's other settings when it adopts", async () => {
    await getDb().insert(userSettings).values({ userId: OWNER, level: 4, defaultCadences: { founder: 30 } });
    expect(await adoptTimezone("Asia/Tokyo")).toEqual({ adopted: true });
    const [row] = await getDb().select().from(userSettings).where(eq(userSettings.userId, OWNER));
    expect(row).toMatchObject({ timezone: "Asia/Tokyo", timezoneChosen: false, level: 4, defaultCadences: { founder: 30 } });
  });

  it("ignores a timezone that does not exist", async () => {
    expect(await adoptTimezone("Mars/Olympus_Mons")).toEqual({ adopted: false });
    expect(await adoptTimezone("x".repeat(100))).toEqual({ adopted: false });
    expect(await zone()).toBeNull();
  });

  it("changes only the owner's own row", async () => {
    await adoptTimezone("America/Chicago");
    actAs("someone-else");
    await adoptTimezone("Europe/Paris");
    expect(await zone()).toEqual({ timezone: "America/Chicago", chosen: false });
    expect(await zone("someone-else")).toEqual({ timezone: "Europe/Paris", chosen: false });
  });
});

describe("saving Settings", () => {
  it("refuses an empty timezone in the owner's words, and changes nothing", async () => {
    await adoptTimezone("America/Chicago");
    for (const empty of ["", "   "]) {
      expect(await attempt(updateSettings, { timezone: empty, defaultCadences: {} })).toEqual({ ok: false, error: "Enter a timezone, like America/New_York" });
    }
    expect(await zone()).toEqual({ timezone: "America/Chicago", chosen: false });
  });
});
