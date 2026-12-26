"use server";

import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userSettings } from "@/db/schema";
import { isValidTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { revalidateApp } from "@/server/revalidate";
import { settingsInput, type SettingsInput } from "@/server/validation";

export async function updateSettings(raw: SettingsInput): Promise<void> {
  const userId = await requireUserId();
  const input = settingsInput.parse(raw);
  // Saving Settings is the owner choosing their timezone: the browser's no longer replaces it.
  await getDb()
    .insert(userSettings)
    .values({ userId, ...input, timezoneChosen: true })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { ...input, timezoneChosen: true, updatedAt: new Date() },
    });
  revalidateApp(["/settings"]);
}

/**
 * Take the browser's timezone until the owner picks one in Settings (spec 0006
 * section 5). Without it every "today" is the UTC day until Settings unlocks,
 * and an evening log on the US west coast is dated tomorrow. One statement, so
 * a choice saved at the same moment is never overwritten.
 */
export async function adoptTimezone(timezone: string): Promise<{ adopted: boolean }> {
  const userId = await requireUserId();
  if (typeof timezone !== "string" || timezone.length > 64 || !isValidTimeZone(timezone)) return { adopted: false };
  const rows = await getDb()
    .insert(userSettings)
    .values({ userId, timezone })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { timezone, updatedAt: new Date() },
      setWhere: and(eq(userSettings.timezoneChosen, false), ne(userSettings.timezone, timezone)),
    })
    .returning({ userId: userSettings.userId });
  if (rows.length > 0) revalidateApp(["/settings"]);
  return { adopted: rows.length > 0 };
}
