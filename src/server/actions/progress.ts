"use server";

import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userSettings } from "@/db/schema";
import { clampLevel, MAX_LEVEL, nextLevel } from "@/domain/progression";
import { requireUserId } from "@/server/auth";
import { progressStats } from "@/server/queries/progress";
import { revalidateApp } from "@/server/revalidate";
import { UserError } from "@/server/user-error";

async function current(userId: string) {
  const [row] = await getDb()
    .select({ level: userSettings.level, levelSeen: userSettings.levelSeen })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return { level: clampLevel(row?.level ?? 1), levelSeen: row?.levelSeen ?? 1 };
}

async function save(userId: string, patch: Partial<{ level: number; levelSeen: number; showAllFeatures: boolean }>) {
  await getDb()
    .insert(userSettings)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...patch, updatedAt: new Date() } });
  revalidateApp(["/settings", "/import"]);
}

/** Unlock the next level, if its goals are met. One level per call. Returns the new level. */
export async function unlockNextLevel(): Promise<number> {
  const userId = await requireUserId();
  const { level } = await current(userId);
  if (level >= MAX_LEVEL) return level;
  const next = nextLevel(level, await progressStats(userId));
  if (!next?.ready) throw new UserError("Not unlocked yet: finish the goals first.");
  await save(userId, { level: next.level.number });
  return next.level.number;
}

/** Dismiss the "what's new" note for the current level. */
export async function acknowledgeLevel(): Promise<void> {
  const userId = await requireUserId();
  const { level } = await current(userId);
  await save(userId, { levelSeen: level });
}

/** Show every feature now (skip the ramp), or go back to the guided ramp at the level reached. */
export async function setShowAllFeatures(showAll: boolean): Promise<void> {
  const userId = await requireUserId();
  await save(userId, { showAllFeatures: showAll });
}
