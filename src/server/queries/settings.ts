import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userSettings, type UserSettings } from "@/db/schema";
import type { Role } from "@/domain/enums";
import { requireUserId } from "@/server/auth";

export async function getSettings(): Promise<UserSettings> {
  const userId = await requireUserId();
  const db = getDb();
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
  return (
    row ?? {
      userId,
      timezone: "UTC",
      defaultCadences: {},
      createdAt: new Date(0),
      updatedAt: new Date(0),
    }
  );
}

/**
 * The owner's timezone and whether they picked it in Settings. Until they do
 * (or while they have no settings at all) the browser's is adopted (spec 0006
 * section 5), so the layout asks on every page.
 */
export async function getTimezoneChoice(): Promise<{ timezone: string; chosen: boolean }> {
  const userId = await requireUserId();
  const [row] = await getDb()
    .select({ timezone: userSettings.timezone, chosen: userSettings.timezoneChosen })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return row ?? { timezone: "UTC", chosen: false };
}

export async function getCadenceOverrides(): Promise<Partial<Record<Role, number>>> {
  const s = await getSettings();
  return s.defaultCadences as Partial<Record<Role, number>>;
}
