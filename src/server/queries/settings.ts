import { cache } from "react";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userSettings, type UserSettings } from "@/db/schema";
import type { Role } from "@/domain/enums";
import { requireUserId } from "@/server/auth";

/**
 * An owner's settings, or what someone who has saved none starts with. Read once
 * for each page: the layout, the page and its queries share the answer. Outside
 * a page (an action, the agent) every call reads again.
 */
export const settingsOf = cache(async (userId: string): Promise<UserSettings> => {
  const [row] = await getDb().select().from(userSettings).where(eq(userSettings.userId, userId));
  return row ?? { userId, timezone: "UTC", timezoneChosen: false, defaultCadences: {}, level: 1, levelSeen: 1, showAllFeatures: false, createdAt: new Date(0), updatedAt: new Date(0) };
});

export const getSettings = async (): Promise<UserSettings> => settingsOf(await requireUserId());

/**
 * The owner's timezone and whether they picked it in Settings. Until they do
 * (or while they have no settings at all) the browser's is adopted (spec 0006
 * section 5), so the layout asks on every page.
 */
export async function getTimezoneChoice(): Promise<{ timezone: string; chosen: boolean }> {
  const { timezone, timezoneChosen: chosen } = await getSettings();
  return { timezone, chosen };
}

export async function getCadenceOverrides(): Promise<Partial<Record<Role, number>>> {
  return (await getSettings()).defaultCadences;
}
