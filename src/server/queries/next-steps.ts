import { and, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { followUps, interactions, pendingActions, people, reminders, userSettings } from "@/db/schema";
import { capacityLine, splitFocus } from "@/domain/capacity";
import { compareForDashboard } from "@/domain/health";
import { calendarDaysBetween, INTRO_GRACE_DAYS, INTRO_LOOKBACK_DAYS, isSlipping, nextSteps, type ContactSnapshot, type NextStep, type NextStepKind } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { asksFor } from "./ask-snapshots";
import type { Dashboard } from "./dashboard";
import { dealsFor } from "./deal-snapshots";
import { learnedFor, ownerCapacity } from "./history";
import type { PersonRow } from "./people";

/** The fields of a person the decision model reads (a PersonRow, or a person page's record). */
export type NextStepBase = Pick<
  PersonRow,
  "id" | "fullName" | "preferredName" | "health" | "cadenceDays" | "cadenceSetAt" | "createdAt" | "lastInteractionAt" | "roles" | "lpStage" | "lpStageSince" | "dealSourceQuality"
>;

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
 * owner-scoped queries: open promises, reminders, waiting drafts, recent intros,
 * each person's last contact other than an intro they made, what their history
 * has taught (spec 0005), the deals they lead or sent (spec 0007), and the asks
 * they carry or might help with (spec 0008).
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

  const [fus, rems, drafts, intros, nonIntro, [settings], deals, asked] = await Promise.all([
    db
      .select({ id: followUps.id, description: followUps.description, dueAt: followUps.dueAt, madeAt: interactions.occurredAt, personId: interactions.personId })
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
          // An intro the owner made for an ask introduced nobody to the owner; the ask's own steps follow it up.
          eq(interactions.byOwner, false),
          gte(interactions.occurredAt, introSince),
          or(inArray(interactions.personId, ids), inArray(interactions.introducedPersonId, ids)),
        ),
      ),
    db
      .select({ personId: interactions.personId, at: sql<Date>`max(${interactions.occurredAt})`.mapWith((v: string | Date) => new Date(v)) })
      .from(interactions)
      // Hearing back is a conversation: neither an intro they made nor a note the owner jotted is one.
      .where(and(eq(interactions.userId, userId), notInArray(interactions.type, ["intro", "note"]), inArray(interactions.personId, ids)))
      .groupBy(interactions.personId),
    db.select({ timezone: userSettings.timezone }).from(userSettings).where(eq(userSettings.userId, userId)),
    dealsFor(ids),
    asksFor(ids, shortName),
  ]);
  const timeZone = safeTimeZone(settings?.timezone);

  // Names of everyone on either side of an intro, and when the owner first met each introducee around or after it.
  const involved = [...new Set(intros.flatMap((i) => [i.introducer, i.introducee!]))];
  const [names, introduceeTouches, learned] = await Promise.all([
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
    learnedFor(base, now, timeZone),
  ]);
  const nameOf = new Map(names.map((n) => [n.id, shortName(n)]));
  // Intros are often logged after the first meeting: a touch up to a few calendar days before counts (as in the model).
  const firstMeetingAround = (personId: string, at: Date) =>
    introduceeTouches
      .filter((t) => t.personId === personId && calendarDaysBetween(at, t.at, timeZone) >= -INTRO_GRACE_DAYS)
      .reduce<Date | null>((min, t) => (!min || t.at < min ? t.at : min), null);
  const lastNonIntro = new Map(nonIntro.map((r) => [r.personId, r.at]));

  for (const p of base) {
    const introducedBy = intros.filter((i) => i.introducee === p.id && nameOf.has(i.introducer)).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    const led = deals.led.get(p.id);
    out.set(p.id, {
      id: p.id,
      name: shortName(p),
      health: p.health,
      cadenceDays: p.cadenceDays,
      lastContactAt: p.lastInteractionAt,
      lastNonIntroContactAt: lastNonIntro.get(p.id) ?? null,
      roles: p.roles,
      lpStage: p.lpStage,
      lpStageSince: p.lpStageSince,
      dealSourceQuality: p.dealSourceQuality,
      learned: learned.get(p.id),
      openFollowUps: fus.filter((f) => f.personId === p.id).map(({ id, description, dueAt, madeAt }) => ({ id, description, dueAt, madeAt })),
      openReminders: rems
        .filter((r) => r.personId === p.id)
        .map((r) => ({ id: r.id, reason: r.reason, dueAt: r.snoozedUntil && r.snoozedUntil > r.dueAt ? r.snoozedUntil : r.dueAt })),
      pendingDrafts: drafts.filter((d) => d.personId === p.id).length,
      introducedBy: introducedBy ? { name: nameOf.get(introducedBy.introducer)!, at: introducedBy.at } : null,
      introsGiven: intros
        .filter((i) => i.introducer === p.id && nameOf.has(i.introducee!))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .map((i) => ({ toName: nameOf.get(i.introducee!)!, at: i.at, metAt: firstMeetingAround(i.introducee!, i.at) })),
      deal: led ? { ...led.deal, sourceName: led.source ? shortName(led.source) : null } : null,
      sourced: deals.sourced.get(p.id) ?? [],
      asks: asked.led.get(p.id) ?? [],
      candidacies: asked.candidacies.get(p.id) ?? [],
      portfolioCompany: asked.portfolio.get(p.id) ?? null,
    });
  }
  return { snapshots: out, timeZone };
}

/** Just the snapshots, by person id. */
export async function contactSnapshots(base: NextStepBase[], now = new Date()): Promise<Map<string, ContactSnapshot>> {
  return (await loadSnapshots(base, now)).snapshots;
}

/** Ranked steps per person, and the timezone their days were counted in. */
async function stepsIn(base: NextStepBase[], features: FeatureFlags, now: Date): Promise<{ steps: Map<string, NextStep[]>; timeZone: string }> {
  const { snapshots, timeZone } = await loadSnapshots(base, now);
  return { steps: new Map([...snapshots].map(([id, snap]) => [id, nextSteps(snap, now, features, timeZone)])), timeZone };
}

/** Ranked next steps per person (spec 0004), with days counted in the owner's timezone. */
export async function nextStepsFor(base: NextStepBase[], features: FeatureFlags, now = new Date()): Promise<Map<string, NextStep[]>> {
  return (await stepsIn(base, features, now)).steps;
}

export interface ThisWeek {
  /** Who to lead with, most urgent first: everyone on the list unless some were folded. */
  rows: PersonRow[];
  /** Ranked steps for every person passed in, on the list or not. */
  steps: Map<string, NextStep[]>;
  /** Rows that can wait, in ranked order. */
  later: PersonRow[];
  /** What the folded rows are called ("4 more can wait"); null when nothing folded. */
  laterLabel: string | null;
  /** The header sentence sizing the list to the owner's usual week; null without a measured pace. */
  note: string | null;
}

/**
 * Steps that can't wait for a quieter week once they are urgent now: something
 * promised, set or handed to the owner. A promise due in the next few days is
 * only urgent now when it leads the row of someone already long quiet.
 */
const MUST_DO = new Set<NextStepKind>(["keep_promise", "promise_soon", "reminder", "send_draft", "meet_intro"]);
/**
 * A deal waits on the owner as a promise does once it is late in the pipeline or
 * someone vouched for it: a term sheet out, an answer owed after the partner
 * meeting, an intro not yet taken, the thank-you for an investment (all score
 * 80 and over, spec 0007 section 3). An early deal's nudge is sized with the
 * week like any reach-out, so a busy pipeline still folds.
 */
const DEAL_MUST_DO_SCORE = 80;
/** True of a top step that is never folded under "N more can wait". */
export const isMustDoStep = (s: NextStep | undefined): boolean =>
  s != null && s.urgency === "now" && (MUST_DO.has(s.kind) || ((s.kind === "deal" || s.kind === "source_loop") && s.score >= DEAL_MUST_DO_SCORE));
/** Before the owner's pace is known, a list with more never-contacted people than this leads with a few. */
const FIRST_DAY = { foldAbove: 7, keep: 5 };

/**
 * This week (spec 0004 §3): everyone due or cold by their cadence, plus anyone
 * whose next step is urgent (score 60+ or "now") or who is slipping by their
 * own rhythm, ranked by that step. The web page and the agent (whats_due, the
 * brief, its context) all list these rows.
 *
 * Unless `fold` is false (a role-filtered view shows everyone), the list is
 * sized to the owner's real week (spec 0005 §3): `rows` leads and `later` can
 * wait. Until that pace is measured, only a long run of never-contacted people
 * is folded.
 */
export async function thisWeek(d: Pick<Dashboard, "all" | "attention">, features: FeatureFlags, now = new Date(), opts: { fold?: boolean } = {}): Promise<ThisWeek> {
  const { steps, timeZone } = await stepsIn(d.all, features, now);
  const due = new Set(d.attention.map((p) => p.id));
  const top = (id: string) => steps.get(id)?.[0];
  const rows = d.all
    .filter((p) => {
      const s = top(p.id);
      return due.has(p.id) || (s != null && s.kind !== "all_good" && (s.urgency === "now" || s.score >= 60 || isSlipping(s)));
    })
    .sort((a, b) => (top(b.id)?.score ?? 0) - (top(a.id)?.score ?? 0) || compareForDashboard(a, b));
  const everyone: ThisWeek = { rows, steps, later: [], laterLabel: null, note: null };
  if (opts.fold === false || rows.length === 0) return everyone;

  const isMustDo = (p: PersonRow) => isMustDoStep(top(p.id));
  const isNew = (p: PersonRow) => p.lastInteractionAt == null && !isMustDo(p);

  const capacity = await ownerCapacity(now, timeZone);
  if (capacity) {
    const { focus, later } = splitFocus(rows, isMustDo, isNew, capacity);
    if (later.length === 0) return everyone;
    return { rows: focus, steps, later, laterLabel: `${later.length} more can wait`, note: capacityLine(capacity, focus.length, later.length) };
  }

  const fresh = rows.filter(isNew);
  if (fresh.length <= FIRST_DAY.foldAbove) return everyone;
  const later = fresh.slice(FIRST_DAY.keep);
  const folded = new Set(later);
  return { rows: rows.filter((p) => !folded.has(p)), steps, later, laterLabel: `${later.length} people you haven't logged anything with yet`, note: null };
}
