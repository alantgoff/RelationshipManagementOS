import { and, count, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { followUps, interactions, people, reminders, userSettings } from "@/db/schema";
import { clampLevel, featuresAt, levelInfo, MAX_LEVEL, nextLevel, type FeatureFlags, type Level, type NextLevel, type ProgressStats } from "@/domain/progression";
import type { ProgressCardProps } from "@/components/ProgressCard";
import { requireUserId } from "@/server/auth";

/** Where the owner is on the guided ramp (spec 0003), and what they can see. */
export interface Progress {
  level: number;
  maxLevel: number;
  /** The level's name and tagline. */
  current: Level;
  /** Every feature visible (the ramp skipped). */
  showAll: boolean;
  features: FeatureFlags;
  /** The next level and the goals toward it; null at the top or when showing everything. */
  next: NextLevel | null;
  /** A level unlocked but not yet acknowledged: show its "what's new" note. */
  justUnlocked: Level | null;
}

/** Counts the ramp's goals are measured against, for the current owner. */
export async function progressStats(userId: string): Promise<ProgressStats> {
  const db = getDb();
  const live = and(eq(people.userId, userId), isNull(people.archivedAt));
  const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);
  const [all, withCadence, withRoles, logged, fu, fuDone, rem, remDone, fund] = await Promise.all([
    db.select({ n: count() }).from(people).where(live),
    db.select({ n: count() }).from(people).where(and(live, isNotNull(people.cadenceDays))),
    db.select({ n: count() }).from(people).where(and(live, sql`cardinality(${people.roles}) > 0`)),
    db.select({ n: count() }).from(interactions).where(eq(interactions.userId, userId)),
    db.select({ n: count() }).from(followUps).where(eq(followUps.userId, userId)),
    db.select({ n: count() }).from(followUps).where(and(eq(followUps.userId, userId), isNotNull(followUps.completedAt))),
    db.select({ n: count() }).from(reminders).where(eq(reminders.userId, userId)),
    db.select({ n: count() }).from(reminders).where(and(eq(reminders.userId, userId), isNotNull(reminders.completedAt))),
    db
      .select({ n: count() })
      .from(people)
      .where(
        and(
          eq(people.userId, userId),
          or(
            isNotNull(people.lpStage),
            isNotNull(people.dealSourceQuality),
            sql`exists (select 1 from ${interactions} i where i.user_id = ${userId} and (i.introduced_person_id = ${people.id} or (i.person_id = ${people.id} and i.type = 'intro')))`,
          ),
        ),
      ),
  ]);
  return {
    people: n(all),
    peopleWithCadence: n(withCadence),
    peopleWithRoles: n(withRoles),
    interactions: n(logged),
    promises: n(fu) + n(rem),
    promisesKept: n(fuDone) + n(remDone),
    fundSignals: n(fund),
  };
}

/** The current owner's progress. */
export async function getProgress(): Promise<Progress> {
  return getProgressFor(await requireUserId());
}

export async function getProgressFor(userId: string): Promise<Progress> {
  const [row] = await getDb()
    .select({ level: userSettings.level, levelSeen: userSettings.levelSeen, showAll: userSettings.showAllFeatures })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  const level = clampLevel(row?.level ?? 1);
  const showAll = row?.showAll ?? false;
  const seen = row?.levelSeen ?? 1;
  const next = !showAll && level < MAX_LEVEL ? nextLevel(level, await progressStats(userId)) : null;
  return {
    level,
    maxLevel: MAX_LEVEL,
    current: levelInfo(level),
    showAll,
    features: featuresAt(level, showAll),
    next,
    justUnlocked: !showAll && level > seen && level > 1 ? levelInfo(level) : null,
  };
}

/** What the home screen's progress card shows, or null when there's nothing to show. */
export function progressCardProps(p: Progress): ProgressCardProps | null {
  if (!p.next && !p.justUnlocked) return null;
  return {
    level: p.level,
    maxLevel: p.maxLevel,
    levelName: p.current.name,
    next: p.next
      ? { number: p.next.level.number, name: p.next.level.name, tagline: p.next.level.tagline, ready: p.next.ready, goals: p.next.goals }
      : null,
    justUnlocked: p.justUnlocked ? { number: p.justUnlocked.number, name: p.justUnlocked.name, whatsNew: p.justUnlocked.whatsNew } : null,
  };
}
