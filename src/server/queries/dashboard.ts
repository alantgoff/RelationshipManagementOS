import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { followUps, interactions, people, reminders } from "@/db/schema";
import type { Role } from "@/domain/enums";
import { compareForDashboard, isDashboardHealth } from "@/domain/health";
import { localDate, safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { listPeople, type PersonRow } from "./people";
import { getSettings } from "./settings";

export interface DashboardFollowUp {
  id: string;
  description: string;
  dueAt: Date | null;
  personId: string;
  personName: string;
  interactionSummary: string;
  overdue: boolean;
}

export interface DashboardReminder {
  id: string;
  reason: string;
  dueAt: Date;
  personId: string;
  personName: string;
  overdue: boolean;
}

export interface Dashboard {
  attention: PersonRow[];
  /** Every live person matching the filter, for callers that rank them another way (This week's next steps). */
  all: PersonRow[];
  followUps: DashboardFollowUp[];
  reminders: DashboardReminder[];
  totals: { people: number; withCadence: number };
  /** The owner's timezone: `overdue` is decided by its calendar days, and `relativeDue` takes it to count them the same way. */
  timeZone: string;
}

const WEEK_MS = 7 * 86_400_000;

export async function getDashboard(roleFilter?: Role, now = new Date()): Promise<Dashboard> {
  const userId = await requireUserId();
  const db = getDb();
  const horizon = new Date(now.getTime() + WEEK_MS);

  const hasRole = roleFilter && sql`${roleFilter}::role = any(${people.roles})`;

  const [all, fuRows, remRows, settings] = await Promise.all([
    listPeople({ role: roleFilter }, now),
    db
      .select({
        id: followUps.id,
        description: followUps.description,
        dueAt: followUps.dueAt,
        personId: people.id,
        personName: people.fullName,
        interactionSummary: interactions.summary,
      })
      .from(followUps)
      .innerJoin(interactions, eq(interactions.id, followUps.interactionId))
      .innerJoin(people, eq(people.id, interactions.personId))
      .where(
        and(
          eq(followUps.userId, userId),
          isNull(followUps.completedAt),
          isNull(people.archivedAt),
          or(isNull(followUps.dueAt), lte(followUps.dueAt, horizon)),
          hasRole,
        ),
      )
      .orderBy(sql`${followUps.dueAt} asc nulls last`),
    db
      .select({
        id: reminders.id,
        reason: reminders.reason,
        dueAt: reminders.dueAt,
        personId: people.id,
        personName: people.fullName,
      })
      .from(reminders)
      .innerJoin(people, eq(people.id, reminders.personId))
      .where(
        and(
          eq(reminders.userId, userId),
          isNull(reminders.completedAt),
          isNull(people.archivedAt),
          lte(reminders.dueAt, horizon),
          or(isNull(reminders.snoozedUntil), lte(reminders.snoozedUntil, now)),
          hasRole,
        ),
      )
      .orderBy(asc(reminders.dueAt)),
    getSettings(),
  ]);

  // Overdue counts calendar days where the owner is, as the next-step model does: a promise for today
  // is stored at noon, and is not late until the day has ended (spec 0005).
  const timeZone = safeTimeZone(settings.timezone);
  const today = localDate(now, timeZone);
  const overdue = (dueAt: Date) => localDate(dueAt, timeZone) < today;

  return {
    attention: all.filter((p) => isDashboardHealth(p.health)).sort(compareForDashboard),
    all,
    followUps: fuRows.map((f) => ({ ...f, overdue: f.dueAt != null && overdue(f.dueAt) })),
    reminders: remRows.map((r) => ({ ...r, overdue: overdue(r.dueAt) })),
    totals: { people: all.length, withCadence: all.filter((p) => p.cadenceDays != null).length },
    timeZone,
  };
}
