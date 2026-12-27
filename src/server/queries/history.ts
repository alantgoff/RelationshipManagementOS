import { and, eq, gte, inArray, min, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { interactions } from "@/db/schema";
import { learnCapacity, type Capacity } from "@/domain/capacity";
import { HISTORY_LOOKBACK_DAYS, learnHistory, type Learned, type Touch } from "@/domain/history";
import { requireUserId } from "@/server/auth";

/**
 * What the owner's log teaches (spec 0005 §5), read fresh each time so the web
 * and the agent always agree. Owner-scoped: neither loader takes a user id.
 */

const DAY_MS = 86_400_000;
/** The pure functions cut by calendar day; two extra days cover any timezone's boundary. */
const BOUNDARY_DAYS = 2;
/** This week plus the 8 complete weeks before it is at most 63 days; 70 leaves room. */
const CAPACITY_LOOKBACK_DAYS = 70;

/** What history says about each person in `base`, in one query. Everyone gets an entry. */
export async function learnedFor(
  base: { id: string; cadenceSetAt: Date | null; createdAt: Date; lpStageSince: Date | null }[],
  now: Date,
  timeZone: string,
): Promise<Map<string, Learned>> {
  const userId = await requireUserId();
  const out = new Map<string, Learned>();
  if (base.length === 0) return out;
  const ids = base.map((p) => p.id);
  const since = new Date(now.getTime() - (HISTORY_LOOKBACK_DAYS + BOUNDARY_DAYS) * DAY_MS);
  const rows = await getDb()
    .select({ personId: interactions.personId, type: interactions.type, at: interactions.occurredAt })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), inArray(interactions.personId, ids), gte(interactions.occurredAt, since)));
  const touches = new Map<string, Touch[]>();
  for (const r of rows) {
    const list = touches.get(r.personId);
    if (list) list.push(r);
    else touches.set(r.personId, [r]);
  }
  for (const p of base) {
    // Trust restarts when the schedule last really changed, not on any other edit (spec 0005 1.7).
    // A record with no change on file counts from the day it was added, so a backfilled history is not trusted at once.
    const recordEditedAt = p.cadenceSetAt ?? p.createdAt;
    out.set(p.id, learnHistory({ touches: touches.get(p.id) ?? [], recordEditedAt, lpStageSince: p.lpStageSince }, now, timeZone));
  }
  return out;
}

/**
 * How many people the owner really reaches in a week, or null until it is
 * measured. Conversations with archived people count: they were part of the week.
 */
export async function ownerCapacity(now: Date, timeZone: string): Promise<Capacity | null> {
  const userId = await requireUserId();
  const db = getDb();
  const since = new Date(now.getTime() - CAPACITY_LOOKBACK_DAYS * DAY_MS);
  const [touches, [first]] = await Promise.all([
    db
      .select({ personId: interactions.personId, at: interactions.occurredAt })
      .from(interactions)
      .where(and(eq(interactions.userId, userId), ne(interactions.type, "note"), gte(interactions.occurredAt, since))),
    // When the first log was saved, not when it says it happened: a backfilled history is not a measured pace.
    db.select({ at: min(interactions.createdAt) }).from(interactions).where(eq(interactions.userId, userId)),
  ]);
  return learnCapacity(touches, first.at, now, timeZone);
}
