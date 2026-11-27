import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { followUps, interactions, pendingActions, people, reminders, userSettings } from "@/db/schema";
import { compareForDashboard } from "@/domain/health";
import { calendarDaysBetween, INTRO_GRACE_DAYS, INTRO_LOOKBACK_DAYS, nextSteps, type ContactSnapshot, type NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import type { Dashboard } from "./dashboard";
import type { PersonRow } from "./people";

/** The fields of a person the decision model reads (a PersonRow, or a person page's record). */
export type NextStepBase = Pick<PersonRow, "id" | "fullName" | "preferredName" | "health" | "cadenceDays" | "lastInteractionAt" | "roles" | "lpStage" | "dealSourceQuality">;

const HONORIFICS = new Set(["dr", "prof", "mr", "mrs", "ms", "mx", "sir", "dame", "rev"]);
const KINSHIP = new Set(["aunt", "auntie", "uncle", "grandma", "grandpa", "granny", "nana", "cousin"]);

/**
 * What to call someone in a sentence: their preferred name, else their first
 * name, skipping honorifics ("Dr. Sarah Chen" → "Sarah") and keeping kinship
 * words with the name ("Aunt Linda").
 */
export function shortName(p: { fullName: string; preferredName: string | null }): string {
  if (p.preferredName?.trim()) return p.preferredName.trim();
  const words = p.fullName.trim().split(/\s+/);
  const bare = (w: string) => w.toLowerCase().replace(/\.$/, "");
  const rest = words.length > 1 && HONORIFICS.has(bare(words[0])) ? words.slice(1) : words;
  if (rest.length > 1 && KINSHIP.has(bare(rest[0]))) return `${rest[0]} ${rest[1]}`;
  return rest[0] ?? p.fullName;
}

/**
 * Snapshots for the decision model (spec 0004), loaded in a few batched,
 * owner-scoped queries: open promises, reminders, waiting drafts, recent intros
 * and each person's last contact other than an intro they made.
 */
export async function loadSnapshots(base: NextStepBase[], now = new Date()): Promise<{ snapshots: Map<string, ContactSnapshot>; timeZone: string }> {
  const userId = await requireUserId();
  const db = getDb();
  const ids = base.map((p) => p.id);
  const out = new Map<string, ContactSnapshot>();
  if (ids.length === 0) return { snapshots: out, timeZone: "UTC" };
  const introSince = new Date(now.getTime() - INTRO_LOOKBACK_DAYS * 86_400_000);
  // The grace is in calendar days; load two extra days so any timezone's boundary is covered.
  const touchesSince = new Date(introSince.getTime() - (INTRO_GRACE_DAYS + 2) * 86_400_000);

  const [fus, rems, drafts, intros, nonIntro] = await Promise.all([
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
    db
      .select({ personId: interactions.personId, at: sql<Date>`max(${interactions.occurredAt})`.mapWith((v: string | Date) => new Date(v)) })
      .from(interactions)
      .where(and(eq(interactions.userId, userId), ne(interactions.type, "intro"), inArray(interactions.personId, ids)))
      .groupBy(interactions.personId),
  ]);

  // Names of everyone on either side of an intro, and when the owner first met each introducee around or after it.
  const involved = [...new Set(intros.flatMap((i) => [i.introducer, i.introducee!]))];
  const [names, introduceeTouches, [settings]] = await Promise.all([
    involved.length
      ? db.select({ id: people.id, fullName: people.fullName, preferredName: people.preferredName }).from(people).where(and(eq(people.userId, userId), inArray(people.id, involved)))
      : Promise.resolve([]),
    involved.length
      ? db
          .select({ personId: interactions.personId, at: interactions.occurredAt })
          .from(interactions)
          .where(
            and(
              eq(interactions.userId, userId),
              gte(interactions.occurredAt, touchesSince),
              inArray(interactions.personId, [...new Set(intros.map((i) => i.introducee!))]),
            ),
          )
      : Promise.resolve([]),
    db.select({ timezone: userSettings.timezone }).from(userSettings).where(eq(userSettings.userId, userId)),
  ]);
  const timeZone = safeTimeZone(settings?.timezone);
  const nameOf = new Map(names.map((n) => [n.id, shortName(n)]));
  // Intros are often logged after the first meeting: a touch up to a few calendar days before counts (as in the model).
  const firstMeetingAround = (personId: string, at: Date) =>
    introduceeTouches
      .filter((t) => t.personId === personId && calendarDaysBetween(at, t.at, timeZone) >= -INTRO_GRACE_DAYS)
      .reduce<Date | null>((min, t) => (!min || t.at < min ? t.at : min), null);
  const lastNonIntro = new Map(nonIntro.map((r) => [r.personId, r.at]));

  for (const p of base) {
    const introducedBy = intros.filter((i) => i.introducee === p.id && nameOf.has(i.introducer)).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    out.set(p.id, {
      id: p.id,
      name: shortName(p),
      health: p.health,
      cadenceDays: p.cadenceDays,
      lastContactAt: p.lastInteractionAt,
      lastNonIntroContactAt: lastNonIntro.get(p.id) ?? null,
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
        .map((i) => ({ toName: nameOf.get(i.introducee!)!, at: i.at, metAt: firstMeetingAround(i.introducee!, i.at) })),
    });
  }
  return { snapshots: out, timeZone };
}

/** Just the snapshots, by person id. */
export async function contactSnapshots(base: NextStepBase[], now = new Date()): Promise<Map<string, ContactSnapshot>> {
  return (await loadSnapshots(base, now)).snapshots;
}

/** Ranked next steps per person (spec 0004), with days counted in the owner's timezone. */
export async function nextStepsFor(base: NextStepBase[], features: FeatureFlags, now = new Date()): Promise<Map<string, NextStep[]>> {
  const { snapshots, timeZone } = await loadSnapshots(base, now);
  return new Map([...snapshots].map(([id, snap]) => [id, nextSteps(snap, now, features, timeZone)]));
}

/**
 * This week (spec 0004 §3): everyone due or cold by their cadence, plus anyone
 * whose next step is urgent (score 60+ or "now"), ranked by that step. The web
 * page and the agent (whats_due, the brief, its context) all list these rows.
 */
export async function thisWeek(d: Pick<Dashboard, "all" | "attention">, features: FeatureFlags, now = new Date()): Promise<{ rows: PersonRow[]; steps: Map<string, NextStep[]> }> {
  const steps = await nextStepsFor(d.all, features, now);
  const due = new Set(d.attention.map((p) => p.id));
  const top = (id: string) => steps.get(id)?.[0];
  const rows = d.all
    .filter((p) => {
      const s = top(p.id);
      return due.has(p.id) || (s != null && s.kind !== "all_good" && (s.urgency === "now" || s.score >= 60));
    })
    .sort((a, b) => (top(b.id)?.score ?? 0) - (top(a.id)?.score ?? 0) || compareForDashboard(a, b));
  return { rows, steps };
}
