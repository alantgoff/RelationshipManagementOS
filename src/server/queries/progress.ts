import { cache } from "react";
import { and, eq, isNotNull, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { asks, channelBindings, companies, followUps, interactions, modelSettings, people, personTags, reminders } from "@/db/schema";
import { clampLevel, featuresAt, levelInfo, MAX_LEVEL, nextLevel, type FeatureFlags, type Level, type NextLevel, type ProgressStats } from "@/domain/progression";
import type { ProgressCardProps } from "@/components/ProgressCard";
import { requireUserId } from "@/server/auth";
import { settingsOf } from "./settings";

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
  /** The assistant is in the menu: unlocked, or a model is connected (spec 0010). */
  assistant: boolean;
}

/** Counts the ramp's goals are measured against, for one owner. */
export async function progressStats(userId: string): Promise<ProgressStats> {
  const db = getDb();
  const { timezone } = await settingsOf(userId);
  const n = (where?: SQL) => sql<number>`count(*) filter (where ${where ?? sql`true`})`.mapWith(Number);
  const live = (where?: SQL) => n(and(isNull(people.archivedAt), where));
  const filled = (column: AnyColumn) => sql`coalesce(${column}, '') <> ''`;
  const [[who], [logged], [promised], [reminded], [firms], [asked]] = await Promise.all([
    db
      .select({
        people: live(),
        peopleWithCadence: live(isNotNull(people.cadenceDays)),
        peopleContacted: live(sql`exists (select 1 from ${interactions} i where i.user_id = ${userId} and i.person_id = ${people.id})`),
        peopleWithRoles: live(sql`cardinality(${people.roles}) > 0`),
        // A company is asked for from level 1 (spec 0007), so it is not a detail.
        peopleWithDetails: live(
          or(
            ...[people.preferredName, people.email, people.phone, people.title, people.location, people.howWeMet, people.notes].map(filled),
            sql`exists (select 1 from ${personTags} pt where pt.person_id = ${people.id})`,
          ),
        ),
        fund: n(
          or(
            isNotNull(people.lpStage),
            isNotNull(people.dealSourceQuality),
            sql`exists (select 1 from ${interactions} i where i.user_id = ${userId} and (i.introduced_person_id = ${people.id} or (i.person_id = ${people.id} and i.type = 'intro')))`,
          ),
        ),
      })
      .from(people)
      .where(eq(people.userId, userId)),
    db
      .select({ interactions: n(), activeDays: sql<number>`count(distinct (${interactions.occurredAt} at time zone ${timezone || "UTC"})::date)`.mapWith(Number) })
      .from(interactions)
      .where(eq(interactions.userId, userId)),
    db.select({ all: n(), kept: n(isNotNull(followUps.completedAt)) }).from(followUps).where(eq(followUps.userId, userId)),
    db.select({ all: n(), kept: n(isNotNull(reminders.completedAt)) }).from(reminders).where(eq(reminders.userId, userId)),
    db.select({ deals: n(and(isNull(companies.archivedAt), isNotNull(companies.dealStage))) }).from(companies).where(eq(companies.userId, userId)),
    // Something a company asked for, taken on (spec 0008): a fund signal like an LP stage or an intro.
    db.select({ taken: n() }).from(asks).where(eq(asks.userId, userId)),
  ]);
  const { fund, ...counts } = who;
  return { ...counts, ...logged, ...firms, promises: promised.all + reminded.all, promisesKept: promised.kept + reminded.kept, fundSignals: fund + asked.taken };
}

/** The current owner's progress. */
export async function getProgress(): Promise<Progress> {
  return getProgressFor(await requireUserId());
}

/** Just the owner's unlocked features: one query, for callers that don't show progress (the agent). */
export async function ownerFeatures(userId: string): Promise<FeatureFlags> {
  const s = await settingsOf(userId);
  return featuresAt(clampLevel(s.level), s.showAllFeatures);
}

/** Read once for each page: the layout and the page share it. */
export const getProgressFor = cache(async (userId: string): Promise<Progress> => {
  const [settings, [binding], modelSaved] = await Promise.all([
    settingsOf(userId),
    getDb().select({ verifiedAt: channelBindings.verifiedAt }).from(channelBindings).where(eq(channelBindings.userId, userId)),
    getDb().$count(modelSettings, eq(modelSettings.userId, userId)),
  ]);
  const level = clampLevel(settings.level);
  const showAll = settings.showAllFeatures;
  const justUnlocked = !showAll && level > settings.levelSeen && level > 1 ? levelInfo(level) : null;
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
    assistant: modelSaved > 0 || featuresAt(level, showAll).agent,
  };
});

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
