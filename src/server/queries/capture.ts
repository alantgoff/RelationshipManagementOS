import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { companies, followUps, interactions, people, reminders } from "@/db/schema";
import type { CaptureInput, KnownCompany, OpenItem } from "@/domain/language/types";
import { localDate, safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { listPeople } from "./people";
import { getSettings } from "./settings";

/** Everything the sentence reader may name (spec 0006): the owner's people, companies and open promises, and their today. */
export async function captureIndex(now = new Date()): Promise<Required<Pick<CaptureInput, "today" | "people" | "companies" | "open">> & { tz: string }> {
  const userId = await requireUserId();
  const db = getDb();
  const [settings, everyone, firms, promised, reminded] = await Promise.all([
    getSettings(),
    listPeople({}, now),
    db
      .select({ company: companies, sender: people.fullName })
      .from(companies)
      .leftJoin(people, and(eq(people.id, companies.sourcePersonId), eq(people.userId, userId)))
      .where(eq(companies.userId, userId))
      // Of two names equally close to what was typed, the company added first is offered.
      .orderBy(asc(companies.createdAt), asc(companies.id)),
    db
      .select({ id: followUps.id, personId: interactions.personId, text: followUps.description, dueAt: followUps.dueAt })
      .from(followUps)
      .innerJoin(interactions, eq(interactions.id, followUps.interactionId))
      .innerJoin(people, eq(people.id, interactions.personId))
      .where(and(eq(followUps.userId, userId), isNull(followUps.completedAt), isNull(people.archivedAt))),
    db
      .select({ id: reminders.id, personId: reminders.personId, text: reminders.reason, dueAt: reminders.dueAt })
      .from(reminders)
      .innerJoin(people, eq(people.id, reminders.personId))
      .where(and(eq(reminders.userId, userId), isNull(reminders.completedAt), isNull(people.archivedAt))),
  ]);
  const tz = safeTimeZone(settings.timezone);
  const open = (table: OpenItem["table"], rows: typeof promised): OpenItem[] =>
    rows.map((r) => ({ table, id: r.id, personId: r.personId, text: r.text, dueOn: r.dueAt ? localDate(r.dueAt, tz) : null }));
  return {
    tz,
    today: localDate(now, tz),
    people: everyone.map(({ id, fullName, preferredName, company, companyId, lastInteractionAt }) => ({ id, fullName, preferredName, company, companyId, lastInteractionAt })),
    companies: firms.map(
      ({ company: { id, name, kind, round, sector, raisingUsd, dealStage, revisitOn, sourcePersonId, archivedAt }, sender }): KnownCompany => ({
        id,
        name,
        kind,
        round,
        sector,
        raisingUsd,
        dealStage,
        revisitOn,
        source: sourcePersonId ? { id: sourcePersonId, name: sender ?? "Someone else" } : null,
        archived: archivedAt !== null,
      }),
    ),
    open: [...open("follow_up", promised), ...open("reminder", reminded)],
  };
}
