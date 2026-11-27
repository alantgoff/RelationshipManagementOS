import { and, eq, gte, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { followUps, interactions, pendingActions, people, reminders } from "@/db/schema";
import { INTRO_WINDOW_DAYS, nextSteps, type ContactSnapshot, type NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { requireUserId } from "@/server/auth";
import type { PersonRow } from "./people";

/** The fields of a person the decision model reads (a PersonRow, or a person page's record). */
export type NextStepBase = Pick<PersonRow, "id" | "fullName" | "preferredName" | "health" | "cadenceDays" | "lastInteractionAt" | "roles" | "lpStage" | "dealSourceQuality">;

const shortName = (p: { fullName: string; preferredName: string | null }) => p.preferredName?.trim() || p.fullName.trim().split(/\s+/)[0];

/**
 * Snapshots for the decision model (spec 0004), loaded in a few batched,
 * owner-scoped queries: open promises, reminders, waiting drafts and recent intros.
 */
export async function contactSnapshots(base: NextStepBase[], now = new Date()): Promise<Map<string, ContactSnapshot>> {
  const userId = await requireUserId();
  const db = getDb();
  const ids = base.map((p) => p.id);
  const out = new Map<string, ContactSnapshot>();
  if (ids.length === 0) return out;
  const introSince = new Date(now.getTime() - INTRO_WINDOW_DAYS * 2 * 86_400_000);

  const [fus, rems, drafts, intros] = await Promise.all([
    db
      .select({ id: followUps.id, description: followUps.description, dueAt: followUps.dueAt, personId: interactions.personId })
      .from(followUps)
      .innerJoin(interactions, eq(interactions.id, followUps.interactionId))
      .where(and(eq(followUps.userId, userId), isNull(followUps.completedAt), inArray(interactions.personId, ids))),
    db
      .select({ id: reminders.id, reason: reminders.reason, dueAt: reminders.dueAt, snoozedUntil: reminders.snoozedUntil, personId: reminders.personId })
      .from(reminders)
      .where(and(eq(reminders.userId, userId), isNull(reminders.completedAt), inArray(reminders.personId, ids))),
    db
      .select({ personId: pendingActions.personId })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, userId), eq(pendingActions.status, "pending"), inArray(pendingActions.personId, ids))),
    db
      .select({ introducer: interactions.personId, introducee: interactions.introducedPersonId, at: interactions.occurredAt })
      .from(interactions)
      .where(
        and(
          eq(interactions.userId, userId),
          isNotNull(interactions.introducedPersonId),
          gte(interactions.occurredAt, introSince),
          or(inArray(interactions.personId, ids), inArray(interactions.introducedPersonId, ids)),
        ),
      ),
  ]);

  // Names of everyone on either side of an intro, and when the owner first met each introducee after the intro.
  const involved = [...new Set(intros.flatMap((i) => [i.introducer, i.introducee!]))];
  const [names, introduceeTouches] = involved.length
    ? await Promise.all([
        db.select({ id: people.id, fullName: people.fullName, preferredName: people.preferredName }).from(people).where(and(eq(people.userId, userId), inArray(people.id, involved))),
        db
          .select({ personId: interactions.personId, at: interactions.occurredAt })
          .from(interactions)
          .where(and(eq(interactions.userId, userId), gte(interactions.occurredAt, introSince), inArray(interactions.personId, [...new Set(intros.map((i) => i.introducee!))]))),
      ])
    : [[], []];
  const nameOf = new Map(names.map((n) => [n.id, shortName(n)]));
  const firstMeetingAfter = (personId: string, at: Date) =>
    introduceeTouches.filter((t) => t.personId === personId && t.at > at).reduce<Date | null>((min, t) => (!min || t.at < min ? t.at : min), null);

  for (const p of base) {
    const introducedBy = intros
      .filter((i) => i.introducee === p.id && nameOf.has(i.introducer))
      .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    out.set(p.id, {
      id: p.id,
      name: shortName(p),
      health: p.health,
      cadenceDays: p.cadenceDays,
      lastContactAt: p.lastInteractionAt,
      roles: p.roles,
      lpStage: p.lpStage,
      dealSourceQuality: p.dealSourceQuality,
      openFollowUps: fus.filter((f) => f.personId === p.id).map(({ id, description, dueAt }) => ({ id, description, dueAt })),
      openReminders: rems
        .filter((r) => r.personId === p.id)
        .map((r) => ({ id: r.id, reason: r.reason, dueAt: r.snoozedUntil && r.snoozedUntil > r.dueAt ? r.snoozedUntil : r.dueAt })),
      pendingDrafts: drafts.filter((d) => d.personId === p.id).length,
      introducedBy: introducedBy ? { name: nameOf.get(introducedBy.introducer)!, at: introducedBy.at } : null,
      introsGiven: intros
        .filter((i) => i.introducer === p.id && nameOf.has(i.introducee!))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .map((i) => ({ toName: nameOf.get(i.introducee!)!, at: i.at, metAt: firstMeetingAfter(i.introducee!, i.at) })),
    });
  }
  return out;
}

/** Ranked next steps per person (spec 0004). */
export async function nextStepsFor(base: NextStepBase[], features: FeatureFlags, now = new Date()): Promise<Map<string, NextStep[]>> {
  const snaps = await contactSnapshots(base, now);
  return new Map([...snaps].map(([id, snap]) => [id, nextSteps(snap, now, features)]));
}

