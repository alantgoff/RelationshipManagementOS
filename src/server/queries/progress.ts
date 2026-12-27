import { and, count, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { asks, channelBindings, companies, followUps, interactions, people, personTags, reminders, userSettings } from "@/db/schema";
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
  /** The owner's numbers so far, when the card needs them. */
  stats: ProgressStats | null;
  /** A phone is connected to the agent: its settings stay reachable at any level. */
  phoneConnected: boolean;
}

/** Counts the ramp's goals are measured against, for one owner. */
export async function progressStats(userId: string): Promise<ProgressStats> {
  const db = getDb();
  const live = and(eq(people.userId, userId), isNull(people.archivedAt));
  const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);
  const [tzRow] = await db.select({ tz: userSettings.timezone }).from(userSettings).where(eq(userSettings.userId, userId));
  const tz = tzRow?.tz || "UTC";
  const [all, withCadence, contacted, withRoles, withDetails, logged, days, fu, fuDone, rem, remDone, fund, deals, taken] = await Promise.all([
    db.select({ n: count() }).from(people).where(live),
    db.select({ n: count() }).from(people).where(and(live, isNotNull(people.cadenceDays))),
    db.select({ n: count() }).from(people).where(and(live, sql`exists (select 1 from ${interactions} i where i.person_id = ${people.id})`)),
    db.select({ n: count() }).from(people).where(and(live, sql`cardinality(${people.roles}) > 0`)),
    // A company is asked for from level 1 (spec 0007), so it is not a detail.
    db
      .select({ n: count() })
      .from(people)
      .where(
        and(
          live,
          or(
            sql`coalesce(${people.preferredName}, '') <> ''`,
            sql`coalesce(${people.email}, '') <> ''`,
            sql`coalesce(${people.phone}, '') <> ''`,
            sql`coalesce(${people.title}, '') <> ''`,
            sql`coalesce(${people.location}, '') <> ''`,
            sql`coalesce(${people.howWeMet}, '') <> ''`,
            sql`coalesce(${people.notes}, '') <> ''`,
            sql`exists (select 1 from ${personTags} pt where pt.person_id = ${people.id})`,
          ),
        ),
      ),
    db.select({ n: count() }).from(interactions).where(eq(interactions.userId, userId)),
    db
      .select({ n: sql<number>`count(distinct (${interactions.occurredAt} at time zone ${tz})::date)` })
      .from(interactions)
      .where(eq(interactions.userId, userId)),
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
    db
      .select({ n: count() })
      .from(companies)
      .where(and(eq(companies.userId, userId), isNull(companies.archivedAt), isNotNull(companies.dealStage))),
    // Something a company asked for, taken on (spec 0008): a fund signal like an LP stage or an intro.
    db.select({ n: count() }).from(asks).where(eq(asks.userId, userId)),
  ]);
  return {
    people: n(all),
    peopleWithCadence: n(withCadence),
    peopleContacted: n(contacted),
    peopleWithRoles: n(withRoles),
    peopleWithDetails: n(withDetails),
    interactions: n(logged),
    activeDays: n(days),
    promises: n(fu) + n(rem),
    promisesKept: n(fuDone) + n(remDone),
    fundSignals: n(fund) + n(taken),
    deals: n(deals),
  };
}

/** The current owner's progress. */
export async function getProgress(): Promise<Progress> {
  return getProgressFor(await requireUserId());
}

/** Just the owner's unlocked features: one query, for callers that don't show progress (the agent). */
export async function ownerFeatures(userId: string): Promise<FeatureFlags> {
  const [row] = await getDb()
    .select({ level: userSettings.level, showAll: userSettings.showAllFeatures })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return featuresAt(clampLevel(row?.level ?? 1), row?.showAll ?? false);
}

export async function getProgressFor(userId: string): Promise<Progress> {
  const db = getDb();
  const [[row], [binding]] = await Promise.all([
    db
      .select({ level: userSettings.level, levelSeen: userSettings.levelSeen, showAll: userSettings.showAllFeatures })
      .from(userSettings)
      .where(eq(userSettings.userId, userId)),
    db.select({ verifiedAt: channelBindings.verifiedAt }).from(channelBindings).where(eq(channelBindings.userId, userId)),
  ]);
  const level = clampLevel(row?.level ?? 1);
  const showAll = row?.showAll ?? false;
  const seen = row?.levelSeen ?? 1;
  const justUnlocked = !showAll && level > seen && level > 1 ? levelInfo(level) : null;
  const needStats = !showAll && (level < MAX_LEVEL || justUnlocked != null);
  const stats = needStats ? await progressStats(userId) : null;
  return {
    level,
    maxLevel: MAX_LEVEL,
    current: levelInfo(level),
    showAll,
    features: featuresAt(level, showAll),
    next: stats && level < MAX_LEVEL ? nextLevel(level, stats) : null,
    justUnlocked,
    stats,
    phoneConnected: binding?.verifiedAt != null,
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
    recap: p.stats
      ? `So far: ${p.stats.people} ${p.stats.people === 1 ? "person" : "people"} · ${p.stats.interactions} conversation${p.stats.interactions === 1 ? "" : "s"} · ${p.stats.activeDays} day${p.stats.activeDays === 1 ? "" : "s"} in touch`
      : null,
  };
}
