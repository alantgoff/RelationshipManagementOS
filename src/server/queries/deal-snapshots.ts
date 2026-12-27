import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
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

/** A person by name, with where they work: whoever sent a deal is never someone at the company itself. */
export interface NamedSource extends PersonName {
  companyId: string | null;
}

/** Who sent the deal at `companyId`, unless they work there: then it came in directly and nobody is credited. */
export const outsideSource = <T extends NamedSource>(source: T | null | undefined, companyId: string): T | null =>
  source && source.companyId !== companyId ? source : null;

/** A deal as its lead contact carries it, with whoever sent it still a person: the caller words the name. */
export interface LedDeal {
  deal: Omit<DealSnapshot, "sourceName">;
  source: PersonName | null;
}

const toDate = (v: string | Date) => new Date(v);

/**
 * Each company's lead contact: its first founder by date added, else its first
 * person. Archived people never lead, and people added in the same instant (an
 * import) lead in name order. A company with nobody attached has no entry.
 */
export async function leadContacts(companyIds: string[]): Promise<Map<string, PersonName>> {
  const out = new Map<string, PersonName>();
  if (companyIds.length === 0) return out;
  const userId = await requireUserId();
  const rows = await getDb()
    .selectDistinctOn([people.companyId], { companyId: people.companyId, id: people.id, fullName: people.fullName, preferredName: people.preferredName })
    .from(people)
    .where(and(eq(people.userId, userId), inArray(people.companyId, companyIds), isNull(people.archivedAt)))
    .orderBy(people.companyId, sql`('founder' = any(${people.roles})) desc`, asc(people.createdAt), asc(people.fullName), asc(people.id));
  for (const { companyId, ...lead } of rows) out.set(companyId!, lead);
  return out;
}

/**
 * The latest conversation, and the latest meeting or call, with anyone at each
 * company. A note is not a conversation (spec 0007 section 3 words quiet and
 * "since the deal" by conversations), so a jotted note never answers a deal's
 * step. A colleague since archived still counts: the conversation happened.
 */
export async function companyContact(companyIds: string[]): Promise<Map<string, { lastContactAt: Date | null; lastMeetingAt: Date | null }>> {
  const out = new Map<string, { lastContactAt: Date | null; lastMeetingAt: Date | null }>();
  if (companyIds.length === 0) return out;
  const userId = await requireUserId();
  const rows = await getDb()
    .select({
      companyId: people.companyId,
      lastContactAt: sql<Date | null>`max(${interactions.occurredAt}) filter (where ${interactions.type} <> 'note')`.mapWith(toDate),
      lastMeetingAt: sql<Date | null>`max(${interactions.occurredAt}) filter (where ${interactions.type} in ('meeting', 'call'))`.mapWith(toDate),
    })
    .from(interactions)
    .innerJoin(people, eq(people.id, interactions.personId))
    .where(and(eq(interactions.userId, userId), eq(people.userId, userId), inArray(people.companyId, companyIds)))
    .groupBy(people.companyId);
  for (const { companyId, ...contact } of rows) out.set(companyId!, contact);
  return out;
}

/** The owner's people by id, as names. Someone archived is still who they were. */
export async function personNames(ids: string[]): Promise<Map<string, NamedSource>> {
  if (ids.length === 0) return new Map();
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ id: people.id, fullName: people.fullName, preferredName: people.preferredName, companyId: people.companyId })
    .from(people)
    .where(and(eq(people.userId, userId), inArray(people.id, ids)));
  return new Map(rows.map((r) => [r.id, r]));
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
    .where(and(eq(people.userId, userId), inArray(people.id, personIds), isNotNull(people.companyId)));
  const deals = await db
    .select({
      id: companies.id,
      name: companies.name,
      stage: companies.dealStage,
      stageSince: companies.dealStageSince,
      revisitOn: companies.revisitOn,
      revisitSetAt: companies.revisitSetAt,
      sourcePersonId: companies.sourcePersonId,
      toldAt: companies.passToldAt,
    })
    .from(companies)
    .where(
      and(
        eq(companies.userId, userId),
        isNull(companies.archivedAt),
        isNotNull(companies.dealStage),
        or(inArray(companies.id, theirCompanies), inArray(companies.sourcePersonId, personIds)),
      ),
    )
    .orderBy(sql`${companies.dealStageSince} desc nulls last`, asc(companies.name));
  if (deals.length === 0) return { led, sourced };

  const ids = deals.map((d) => d.id);
  const [leads, contact, sources] = await Promise.all([
    leadContacts(ids),
    companyContact(ids),
    personNames([...new Set(deals.flatMap((d) => (d.sourcePersonId ? [d.sourcePersonId] : [])))]),
  ]);
  const asked = new Set(personIds);
  for (const d of deals) {
    const stage = d.stage!;
    const lead = leads.get(d.id);
    // A source who is not the owner's own person (a broken link), or who works at the company, is never named or credited.
    const source = outsideSource(d.sourcePersonId ? sources.get(d.sourcePersonId) : null, d.id);
    if (lead && asked.has(lead.id)) {
      led.set(lead.id, {
        deal: { companyId: d.id, company: d.name, stage, stageSince: d.stageSince, revisitOn: d.revisitOn, revisitSetAt: d.revisitSetAt, toldAt: d.toldAt, lastContactAt: null, lastMeetingAt: null, ...contact.get(d.id) },
        source,
      });
    }
    if (d.sourcePersonId && asked.has(d.sourcePersonId) && source) {
      const list = sourced.get(d.sourcePersonId) ?? [];
      list.push({ companyId: d.id, company: d.name, stage, stageSince: d.stageSince });
      sourced.set(d.sourcePersonId, list);
    }
  }
  return { led, sourced };
}
