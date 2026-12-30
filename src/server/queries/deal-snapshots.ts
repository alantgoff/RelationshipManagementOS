import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { getDb, idIn } from "@/db/client";
import { companies, interactions, people } from "@/db/schema";
import type { DealSnapshot, SourcedDeal } from "@/domain/deal-steps";
import { requireUserId } from "@/server/auth";

/**
 * What the decision model and the company pages read about deals (spec 0007
 * section 3), in a few batched queries. Owner-scoped: nothing here takes a user
 * id, and every query names the owner on both the company and the person.
 */

export interface PersonName {
  id: string;
  fullName: string;
  preferredName: string | null;
}

type NameColumn = "id" | "fullName" | "preferredName";
/** The columns of a PersonName, from the people table or an alias of it. */
export const nameColumns = <T extends Record<NameColumn, AnyPgColumn>>({ id, fullName, preferredName }: T): Pick<T, NameColumn> => ({ id, fullName, preferredName });

/** A deal as its lead contact carries it, with whoever sent it still a person: the caller words the name. */
export interface LedDeal {
  deal: Omit<DealSnapshot, "sourceName">;
  source: PersonName | null;
}

/**
 * Each company's lead contact: its first founder by date added, else its first
 * person. Archived people never lead, and people added in the same instant (an
 * import) lead in name order. A company with nobody attached has no entry.
 */
export async function leadContacts(companyIds: string[]): Promise<Map<string, PersonName>> {
  if (companyIds.length === 0) return new Map();
  const userId = await requireUserId();
  const rows = await getDb()
    .selectDistinctOn([people.companyId], { companyId: people.companyId, lead: nameColumns(people) })
    .from(people)
    .where(and(eq(people.userId, userId), idIn(people.companyId, companyIds), isNull(people.archivedAt)))
    .orderBy(people.companyId, sql`('founder' = any(${people.roles})) desc`, asc(people.createdAt), asc(people.fullName), asc(people.id));
  return new Map(rows.map((r) => [r.companyId!, r.lead]));
}

type CompanyContact = Pick<DealSnapshot, "lastContactAt" | "lastMeetingAt">;

/**
 * The latest conversation, and the latest meeting or call, with anyone at each
 * company. A note is not a conversation (spec 0007 section 3 words quiet and
 * "since the deal" by conversations), so a jotted note never answers a deal's
 * step. A colleague since archived still counts: the conversation happened.
 */
export async function companyContact(companyIds: string[]): Promise<Map<string, CompanyContact>> {
  if (companyIds.length === 0) return new Map();
  const userId = await requireUserId();
  const latest = (where: SQL) => sql<Date | null>`max(${interactions.occurredAt}) filter (where ${where})`.mapWith(interactions.occurredAt);
  const rows = await getDb()
    .select({
      companyId: people.companyId,
      contact: { lastContactAt: latest(ne(interactions.type, "note")), lastMeetingAt: latest(inArray(interactions.type, ["meeting", "call"])) },
    })
    .from(interactions)
    .innerJoin(people, eq(people.id, interactions.personId))
    .where(and(eq(interactions.userId, userId), eq(people.userId, userId), idIn(people.companyId, companyIds)))
    .groupBy(people.companyId);
  return new Map(rows.map((r) => [r.companyId!, r.contact]));
}

/**
 * Who sent the deal at each of these companies. Someone archived is still who
 * they were. A company has no entry when nobody did, when the link is not to
 * one of the owner's people, or when whoever sent it works there: then the deal
 * came in directly and nobody is credited.
 */
export async function outsideSources(companyIds: string[]): Promise<Map<string, PersonName>> {
  if (companyIds.length === 0) return new Map();
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ companyId: companies.id, source: nameColumns(people) })
    .from(companies)
    .innerJoin(people, and(eq(people.id, companies.sourcePersonId), eq(people.userId, userId), sql`${people.companyId} is distinct from ${companies.id}`))
    .where(and(eq(companies.userId, userId), idIn(companies.id, companyIds)));
  return new Map(rows.map((r) => [r.companyId, r.source]));
}

/**
 * The deals these people carry: `led` for a company's lead contact, `sourced`
 * for whoever sent deals (most recent move first). Only companies that are not
 * archived and have a deal stage count. Who leads is read from everyone at the
 * company, so the answer is the same whichever people are asked about.
 */
export async function dealsFor(personIds: string[]): Promise<{ led: Map<string, LedDeal>; sourced: Map<string, SourcedDeal[]> }> {
  const led = new Map<string, LedDeal>();
  const sourced = new Map<string, SourcedDeal[]>();
  if (personIds.length === 0) return { led, sourced };
  const userId = await requireUserId();
  const db = getDb();
  const theirCompanies = db
    .select({ id: people.companyId })
    .from(people)
    .where(and(eq(people.userId, userId), idIn(people.id, personIds), isNotNull(people.companyId)));
  const deals = await db
    .select({
      id: companies.id,
      name: companies.name,
      stage: companies.dealStage,
      stageSince: companies.dealStageSince,
      revisitOn: companies.revisitOn,
      revisitSetAt: companies.revisitSetAt,
      toldAt: companies.passToldAt,
    })
    .from(companies)
    .where(
      and(
        eq(companies.userId, userId),
        isNull(companies.archivedAt),
        isNotNull(companies.dealStage),
        or(inArray(companies.id, theirCompanies), idIn(companies.sourcePersonId, personIds)),
      ),
    )
    .orderBy(sql`${companies.dealStageSince} desc nulls last`, asc(companies.name));
  if (deals.length === 0) return { led, sourced };

  const ids = deals.map((d) => d.id);
  const [leads, contact, sources] = await Promise.all([
    leadContacts(ids),
    companyContact(ids),
    outsideSources(ids),
  ]);
  const asked = new Set(personIds);
  for (const d of deals) {
    const stage = d.stage!;
    const lead = leads.get(d.id);
    const source = sources.get(d.id) ?? null;
    if (lead && asked.has(lead.id)) {
      led.set(lead.id, {
        deal: { companyId: d.id, company: d.name, stage, stageSince: d.stageSince, revisitOn: d.revisitOn, revisitSetAt: d.revisitSetAt, toldAt: d.toldAt, lastContactAt: null, lastMeetingAt: null, ...contact.get(d.id) },
        source,
      });
    }
    if (source && asked.has(source.id)) {
      const deal = { companyId: d.id, company: d.name, stage, stageSince: d.stageSince };
      sourced.set(source.id, [...(sourced.get(source.id) ?? []), deal]);
    }
  }
  return { led, sourced };
}
