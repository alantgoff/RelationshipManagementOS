import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { notificationLog, userSettings } from "@/db/schema";
import { localDate, safeTimeZone } from "@/lib/time";
import type { Executor } from "@/server/people-helpers";

/** Agent preferences (brief time, quiet hours, pause) and the unprompted-message budget (HA-8). */

export type AgentPrefs = Pick<
  typeof userSettings.$inferSelect,
  "timezone" | "proactiveEnabled" | "pausedUntil" | "briefTime" | "quietStart" | "quietEnd" | "dailyUnpromptedLimit"
>;

export async function getAgentPrefs(userId: string): Promise<AgentPrefs> {
  const [row] = await getDb().select().from(userSettings).where(eq(userSettings.userId, userId));
  return {
    timezone: safeTimeZone(row?.timezone),
    proactiveEnabled: row?.proactiveEnabled ?? true,
    pausedUntil: row?.pausedUntil ?? null,
    briefTime: row?.briefTime ?? "07:30",
    quietStart: row?.quietStart ?? "21:00",
    quietEnd: row?.quietEnd ?? "07:00",
    dailyUnpromptedLimit: row?.dailyUnpromptedLimit ?? 3,
  };
}

export async function updateAgentPrefs(userId: string, patch: Partial<Omit<AgentPrefs, "timezone">>): Promise<void> {
  await getDb()
    .insert(userSettings)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...patch, updatedAt: new Date() } });
}

/** Unprompted messages already sent on the owner's local date. */
export async function unpromptedCountToday(userId: string, now: Date, tz: string): Promise<number> {
  return getDb().$count(notificationLog, and(eq(notificationLog.userId, userId), eq(notificationLog.localDate, localDate(now, tz))));
}

/**
 * Claim today's brief slot before composing it, so two overlapping cron ticks
 * can't both send. Returns null if another tick already claimed it.
 */
export async function claimBriefSlot(userId: string, now: Date, tz: string, db: Executor = getDb()): Promise<string | null> {
  const rows = await db
    .insert(notificationLog)
    .values({ userId, kind: "brief", localDate: localDate(now, tz), sentAt: now })
    .onConflictDoNothing()
    .returning({ id: notificationLog.id });
  return rows[0]?.id ?? null;
}

/** Whether today's brief is written, or being written. */
export async function briefClaimed(userId: string, now: Date, tz: string): Promise<boolean> {
  return (await getDb().$count(notificationLog, and(eq(notificationLog.userId, userId), eq(notificationLog.kind, "brief"), eq(notificationLog.localDate, localDate(now, tz))))) > 0;
}

export async function attachNotificationMessage(logId: string, messageId: string, db: Executor = getDb()): Promise<void> {
  await db.update(notificationLog).set({ messageId }).where(eq(notificationLog.id, logId));
}

export async function releaseNotification(logId: string): Promise<void> {
  await getDb().delete(notificationLog).where(eq(notificationLog.id, logId));
}
