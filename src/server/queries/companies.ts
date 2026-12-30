import { cache } from "react";
import { and, asc, count, desc, eq, ilike, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import { getDb, idIn } from "@/db/client";
import { companies, interactions, people, type Company } from "@/db/schema";
import { dealFlowNotes } from "@/domain/deal-notes";
import { DEAL_STAGES, type CompanyKind, type DealStage, type Health, type InteractionType, type Role, type Round } from "@/domain/enums";
import { calendarDaysBetween, type NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { uuid } from "@/server/validation";
import { openAskCounts } from "./asks";
import { companyContact, leadContacts, outsideSources } from "./deal-snapshots";
import { nextStepsFor } from "./next-steps";
import { listPeople } from "./people";
import { getSettings } from "./settings";

/**
 * Company and deal reads (spec 0007 section 4). Owner-scoped through
 * requireUserId(): no read takes a user id, and none returns another owner's
 * company, people or conversations.
 */

export interface CompanyRow {
  id: string;
  name: string;
  kind: CompanyKind;
  round: Round | null;
  sector: string | null;
  dealStage: DealStage | null;
  archivedAt: Date | null;
  /** People there who are not archived. */
  peopleCount: number;
  /** The latest conversation with anyone there. */
  lastContactAt: Date | null;
}

export interface DealRow {
  companyId: string;
  company: string;
  kind: CompanyKind;
  round: Round | null;
  sector: string | null;
  stage: DealStage;
  stageSince: Date | null;
  /** Calendar days in the owner's timezone since the stage was set; null when the clock is unknown. */
  daysAtStage: number | null;
  revisitOn: string | null;
  raisingUsd: number | null;
  passReason: string | null;
  /** Who sent the deal. */
  source: { id: string; name: string } | null;
  /** The lead contact; null when nobody is attached. */
  lead: { id: string; name: string } | null;
  /** The lead contact's next step, from the shared model; null when nobody is attached. */
  step: NextStep | null;
  /** What the company has asked for and is still waiting on (spec 0008). */
  openAsks: number;
}

export interface CompanyDetail {
  company: Company;
  source: { id: string; name: string } | null;
  lead: { id: string; name: string } | null;
  step: NextStep | null;
  /** Everyone linked to the company, archived people last. A note is not a conversation, so it is not when they last spoke. */
  people: { id: string; fullName: string; title: string | null; roles: Role[]; health: Health; lastSpokeAt: Date | null; archivedAt: Date | null }[];
  /** Every conversation with anyone there, newest first. */
  timeline: { id: string; personId: string; personName: string; type: InteractionType; occurredAt: Date; summary: string; notes: string | null }[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const named = (p: { id: string; fullName: string } | null | undefined) => (p ? { id: p.id, name: p.fullName } : null);

/** Ascending, with what is unknown last. */
function ascNullsLast<T extends string | number>(a: T | null, b: T | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

/**
 * The owner's companies by name. `q` matches name, sector or domain without
 * case; `archived` also lists the archived ones, as the people list does.
 */
export async function listCompanies(filter: { kind?: CompanyKind; q?: string; archived?: boolean } = {}): Promise<CompanyRow[]> {
  const userId = await requireUserId();
  const db = getDb();
  const where: SQL[] = [eq(companies.userId, userId)];
  if (!filter.archived) where.push(isNull(companies.archivedAt));
  if (filter.kind) where.push(eq(companies.kind, filter.kind));
  const q = filter.q?.trim();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(or(ilike(companies.name, like), ilike(companies.sector, like), ilike(companies.domain, like))!);
  }
  const rows = await db
    .select({ id: companies.id, name: companies.name, kind: companies.kind, round: companies.round, sector: companies.sector, dealStage: companies.dealStage, archivedAt: companies.archivedAt })
    .from(companies)
    .where(and(...where));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [counts, contact] = await Promise.all([
    db
      .select({ companyId: people.companyId, n: count() })
      .from(people)
      .where(and(eq(people.userId, userId), idIn(people.companyId, ids), isNull(people.archivedAt)))
      .groupBy(people.companyId),
    companyContact(ids),
  ]);
  const peopleAt = new Map(counts.map((c) => [c.companyId, Number(c.n)]));
  return rows.map((r) => ({ ...r, peopleCount: peopleAt.get(r.id) ?? 0, lastContactAt: contact.get(r.id)?.lastContactAt ?? null })).sort(byName);
}

/** The stage each of these companies' deals is at. One that is archived has no entry. */
export async function dealStagesOf(ids: string[]): Promise<Map<string, DealStage | null>> {
  if (ids.length === 0) return new Map();
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ id: companies.id, stage: companies.dealStage })
    .from(companies)
    .where(and(eq(companies.userId, userId), isNull(companies.archivedAt), idIn(companies.id, ids)));
  return new Map(rows.map((r) => [r.id, r.stage]));
}

/** Minimal list for the company field on a form. */
export async function listCompaniesForPicker(): Promise<{ id: string; name: string; kind: CompanyKind }[]> {
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ id: companies.id, name: companies.name, kind: companies.kind })
    .from(companies)
    .where(and(eq(companies.userId, userId), isNull(companies.archivedAt)));
  return rows.sort(byName);
}

/**
 * One company with the people there and one timeline across all of them. The
 * step is what its deal asks of the lead contact, even when something else
 * about them comes first on their own page; with nothing asked, it is their
 * next step.
 */
export async function getCompany(id: string, features: FeatureFlags, now = new Date()): Promise<CompanyDetail | null> {
  const userId = await requireUserId();
  if (!uuid.safeParse(id).success) return null;
  const db = getDb();
  const [company] = await db.select().from(companies).where(and(eq(companies.id, id), eq(companies.userId, userId)));
  if (!company) return null;

  const [members, leads, sources, timeline] = await Promise.all([
    listPeople({ companyIds: [id], includeArchived: true }, now),
    leadContacts([id]),
    outsideSources([id]),
    db
      .select({
        id: interactions.id,
        personId: interactions.personId,
        personName: people.fullName,
        type: interactions.type,
        occurredAt: interactions.occurredAt,
        summary: interactions.summary,
        notes: interactions.notes,
      })
      .from(interactions)
      .innerJoin(people, eq(people.id, interactions.personId))
      .where(and(eq(interactions.userId, userId), eq(people.userId, userId), eq(people.companyId, id)))
      .orderBy(desc(interactions.occurredAt), desc(interactions.createdAt), asc(interactions.id)),
  ]);
  const lead = members.find((p) => p.id === leads.get(id)?.id);
  const steps = lead ? ((await nextStepsFor([lead], features, now)).get(lead.id) ?? []) : [];
  return {
    company,
    source: named(sources.get(id)),
    lead: named(lead),
    step: steps.find((s) => s.kind === "deal" && s.companyId === id) ?? steps[0] ?? null,
    // listPeople sorts by name; the sort is stable, so each group stays in that order.
    people: members
      .map(({ id, fullName, title, roles, health, archivedAt }) => ({ id, fullName, title, roles, health, archivedAt, lastSpokeAt: timeline.find((t) => t.personId === id && t.type !== "note")?.occurredAt ?? null }))
      .sort((a, b) => Number(a.archivedAt != null) - Number(b.archivedAt != null)),
    timeline,
  };
}

/** The pipeline in stage order: longest at a stage first, and Tracking by the day to check back. */
function compareDeals(a: DealRow, b: DealRow): number {
  if (a.stage !== b.stage) return DEAL_STAGES.indexOf(a.stage) - DEAL_STAGES.indexOf(b.stage);
  return (
    (a.stage === "tracking" ? ascNullsLast(a.revisitOn, b.revisitOn) : 0) ||
    ascNullsLast(a.stageSince?.getTime() ?? null, b.stageSince?.getTime() ?? null) ||
    a.company.localeCompare(b.company)
  );
}

/** Built once for each page and moment: the Deals page shows it as a board and as notes. */
const board = cache(async (features: FeatureFlags | null, now: Date): Promise<{ rows: DealRow[]; timeZone: string }> => {
  const userId = await requireUserId();
  const [deals, settings] = await Promise.all([
    getDb()
      .select()
      .from(companies)
      .where(and(eq(companies.userId, userId), isNull(companies.archivedAt), isNotNull(companies.dealStage))),
    getSettings(),
  ]);
  const timeZone = safeTimeZone(settings.timezone);
  if (deals.length === 0) return { rows: [], timeZone };

  const ids = deals.map((c) => c.id);
  const [leads, sources, members, openAsks] = await Promise.all([
    leadContacts(ids),
    outsideSources(ids),
    features ? listPeople({ companyIds: ids }, now) : [],
    openAskCounts(ids),
  ]);
  // Steps come from the loader every other surface uses, asked only about the lead contacts.
  const leadIds = new Set([...leads.values()].map((l) => l.id));
  const steps: Map<string, NextStep[]> = features ? await nextStepsFor(members.filter((p) => leadIds.has(p.id)), features, now) : new Map();

  const rows = deals.map((c): DealRow => {
    const lead = leads.get(c.id);
    return {
      companyId: c.id,
      company: c.name,
      kind: c.kind,
      round: c.round,
      sector: c.sector,
      stage: c.dealStage!,
      stageSince: c.dealStageSince,
      daysAtStage: c.dealStageSince ? Math.max(0, calendarDaysBetween(c.dealStageSince, now, timeZone)) : null,
      revisitOn: c.revisitOn,
      raisingUsd: c.raisingUsd,
      passReason: c.passReason,
      source: named(sources.get(c.id)),
      lead: named(lead),
      step: lead ? (steps.get(lead.id)?.[0] ?? null) : null,
      openAsks: openAsks.get(c.id) ?? 0,
    };
  });
  return { rows: rows.sort(compareDeals), timeZone };
});

/** Every company with a deal that is not archived, in pipeline order (the Deals page). Without `features`, no next steps are worked out. */
export async function dealsBoard(features: FeatureFlags | null, now = new Date()): Promise<DealRow[]> {
  return (await board(features, now)).rows;
}

/** This week's deal flow as plain text for the Monday meeting, from the same rows the Deals page shows. */
export async function dealFlowText(features: FeatureFlags, now = new Date()): Promise<string> {
  const { rows, timeZone } = await board(features, now);
  return dealFlowNotes(
    rows.map((r) => ({ company: r.company, round: r.round, sector: r.sector, stage: r.stage, stageSince: r.stageSince, sourceName: r.source?.name ?? null, step: r.step })),
    now,
    timeZone,
  );
}
