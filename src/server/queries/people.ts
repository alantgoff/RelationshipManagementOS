import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, idIn } from "@/db/client";
import { interactions, people, personTags, tags, type Person } from "@/db/schema";
import type { DealSourceQuality, Health, LpStage, Role } from "@/domain/enums";
import { computeHealth } from "@/domain/health";
import { requireUserId } from "@/server/auth";

export interface PersonRow extends Person {
  tags: string[];
  lastInteractionAt: Date | null;
  lastSummary: string | null;
  health: Health;
}

export type PeopleSort = "health" | "name" | "lastContact" | "dealSource";

export interface PeopleFilter {
  q?: string;
  role?: Role;
  tag?: string;
  lpStage?: LpStage;
  /** Only people at these companies ("who do I know at …"). */
  companyIds?: string[];
  sort?: PeopleSort;
  includeArchived?: boolean;
}

const HEALTH_RANK: Record<Health, number> = { cold: 0, due: 1, never: 2, warm: 3, fresh: 4, no_cadence: 5 };
const QUALITY_RANK: Record<DealSourceQuality, number> = { high: 0, medium: 1, low: 2, unknown: 3 };

/** Owner-scoped people list with tags, last contact, and computed health. */
export async function listPeople(filter: PeopleFilter = {}, now = new Date()): Promise<PersonRow[]> {
  const userId = await requireUserId();
  if (filter.companyIds?.length === 0) return [];
  const db = getDb();
  const tagged = (where: SQL) => sql`exists (select 1 from ${personTags} pt join ${tags} t on t.id = pt.tag_id where pt.person_id = ${people.id} and ${where})`;

  const where: (SQL | undefined)[] = [
    eq(people.userId, userId),
    filter.includeArchived ? undefined : isNull(people.archivedAt),
    filter.companyIds && idIn(people.companyId, filter.companyIds),
    filter.role && sql`${filter.role}::role = any(${people.roles})`,
    filter.lpStage && eq(people.lpStage, filter.lpStage),
    filter.tag ? tagged(sql`t.user_id = ${userId} and t.name = ${filter.tag}`) : undefined,
  ];
  if (filter.q) {
    const like = `%${filter.q.replace(/[%_]/g, "\\$&")}%`;
    where.push(
      or(
        ...[people.fullName, people.preferredName, people.company, people.email, people.notes].map((column) => ilike(column, like)),
        tagged(sql`t.name ilike ${like}`),
        sql`exists (select 1 from ${interactions} i where i.user_id = ${userId} and i.person_id = ${people.id}
          and (i.summary ilike ${like} or i.notes ilike ${like}))`,
      ),
    );
  }

  const last = db
    .select({ at: interactions.occurredAt, summary: interactions.summary })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), eq(interactions.personId, people.id)))
    .orderBy(desc(interactions.occurredAt), desc(interactions.createdAt))
    .limit(1)
    .as("last");
  const rows = await db
    .select({
      person: people,
      lastInteractionAt: last.at,
      lastSummary: last.summary,
      tags: sql<string[]>`array(select t.name from ${personTags} pt join ${tags} t on t.id = pt.tag_id where pt.person_id = ${people.id} order by t.name)`,
    })
    .from(people)
    .leftJoinLateral(last, sql`true`)
    .where(and(...where));

  const result = rows.map(({ person, ...r }): PersonRow => ({ ...person, ...r, health: computeHealth({ cadenceDays: person.cadenceDays, lastInteractionAt: r.lastInteractionAt, now }) }));
  return sortPeople(result, filter.sort ?? "name");
}

const { compare } = new Intl.Collator();
const byName = (a: PersonRow, b: PersonRow) => compare(a.fullName, b.fullName);
const quality = (p: PersonRow) => QUALITY_RANK[p.dealSourceQuality ?? "unknown"];
const SORTS: Record<PeopleSort, (a: PersonRow, b: PersonRow) => number> = {
  name: byName,
  health: (a, b) => HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || byName(a, b),
  lastContact: (a, b) => (a.lastInteractionAt?.getTime() ?? 0) - (b.lastInteractionAt?.getTime() ?? 0) || byName(a, b),
  dealSource: (a, b) => quality(a) - quality(b) || byName(a, b),
};

export const sortPeople = (rows: PersonRow[], sort: PeopleSort): PersonRow[] => rows.sort(SORTS[sort]);

/** Minimal list for pickers (intro target, reminders). */
export async function listPeopleForPicker(): Promise<{ id: string; fullName: string }[]> {
  const userId = await requireUserId();
  return getDb()
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(and(eq(people.userId, userId), isNull(people.archivedAt)))
    .orderBy(asc(people.fullName));
}

export async function listTags(): Promise<string[]> {
  const userId = await requireUserId();
  const rows = await getDb().select({ name: tags.name }).from(tags).where(eq(tags.userId, userId)).orderBy(asc(tags.name));
  return rows.map((r) => r.name);
}

/** Existing (non-archived) people with an email, for import duplicate detection. */
export async function listPeopleWithEmail(): Promise<{ id: string; fullName: string; email: string }[]> {
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ id: people.id, fullName: people.fullName, email: people.email })
    .from(people)
    .where(and(eq(people.userId, userId), isNull(people.archivedAt)));
  return rows.flatMap((r) => (r.email ? [{ ...r, email: r.email }] : []));
}
