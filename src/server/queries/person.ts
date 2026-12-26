import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/db/client";
import { companies, followUps, interactions, memoryFacts, people, personTags, reminders, tags, type FollowUp, type Interaction, type Person, type Reminder } from "@/db/schema";
import type { CompanyKind, DealStage, Health } from "@/domain/enums";
import { computeHealth } from "@/domain/health";
import { requireUserId } from "@/server/auth";

export interface TimelineItem extends Interaction {
  followUps: FollowUp[];
  introducedPersonName: string | null;
  /** Set when this person is the one who was introduced (appears on B's timeline). */
  viaPersonName: string | null;
}

export interface PersonDetail extends Person {
  tags: string[];
  lastInteractionAt: Date | null;
  health: Health;
  timeline: TimelineItem[];
  reminders: Reminder[];
  /** What the agent has learned about this person (current facts only). */
  facts: { id: string; fact: string; sourceKind: string; createdAt: Date }[];
  introsGiven: number;
  introsReceived: number;
  /** The company they are linked to (spec 0007). An archived company carries no deal, so its stage reads null. */
  companyRef: { id: string; name: string; kind: CompanyKind; dealStage: DealStage | null } | null;
}

export async function getPerson(id: string, now = new Date()): Promise<PersonDetail | null> {
  const userId = await requireUserId();
  const db = getDb();

  const [person] = await db.select().from(people).where(and(eq(people.id, id), eq(people.userId, userId)));
  if (!person) return null;

  const introduced = alias(people, "introduced");
  const owner = alias(people, "owner_person");

  const [tagRows, ownRows, viaRows, reminderRows, [counts], [company]] = await Promise.all([
    db
      .select({ name: tags.name })
      .from(personTags)
      .innerJoin(tags, eq(tags.id, personTags.tagId))
      .where(eq(personTags.personId, id))
      .orderBy(asc(tags.name)),
    db
      .select({ interaction: interactions, introducedName: introduced.fullName })
      .from(interactions)
      .leftJoin(introduced, eq(introduced.id, interactions.introducedPersonId))
      .where(and(eq(interactions.personId, id), eq(interactions.userId, userId)))
      .orderBy(desc(interactions.occurredAt)),
    db
      .select({ interaction: interactions, viaName: owner.fullName })
      .from(interactions)
      .innerJoin(owner, eq(owner.id, interactions.personId))
      .where(and(eq(interactions.introducedPersonId, id), eq(interactions.userId, userId)))
      .orderBy(desc(interactions.occurredAt)),
    db
      .select()
      .from(reminders)
      .where(and(eq(reminders.personId, id), eq(reminders.userId, userId)))
      .orderBy(asc(reminders.dueAt)),
    db
      .select({
        given: sql<number>`count(*) filter (where ${interactions.personId} = ${id} and ${interactions.type} = 'intro' and ${interactions.introducedPersonId} is not null and not ${interactions.byOwner})`,
        received: sql<number>`count(*) filter (where ${interactions.introducedPersonId} = ${id} and ${interactions.type} = 'intro' and not ${interactions.byOwner})`,
      })
      .from(interactions)
      .where(eq(interactions.userId, userId)),
    person.companyId
      ? db
          .select({ id: companies.id, name: companies.name, kind: companies.kind, dealStage: companies.dealStage, archivedAt: companies.archivedAt })
          .from(companies)
          .where(and(eq(companies.id, person.companyId), eq(companies.userId, userId)))
      : Promise.resolve([]),
  ]);

  const allIds = [...ownRows, ...viaRows].map((r) => r.interaction.id);
  const fuRows = allIds.length
    ? await db.select().from(followUps).where(sql`${followUps.interactionId} in ${allIds}`).orderBy(asc(followUps.dueAt))
    : [];
  const fuMap = new Map<string, FollowUp[]>();
  for (const f of fuRows) fuMap.set(f.interactionId, [...(fuMap.get(f.interactionId) ?? []), f]);

  const timeline: TimelineItem[] = [
    ...ownRows.map((r) => ({
      ...r.interaction,
      followUps: fuMap.get(r.interaction.id) ?? [],
      introducedPersonName: r.introducedName,
      viaPersonName: null,
    })),
    ...viaRows.map((r) => ({
      ...r.interaction,
      followUps: fuMap.get(r.interaction.id) ?? [],
      introducedPersonName: null,
      viaPersonName: r.viaName,
    })),
  ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());

  const lastInteractionAt = ownRows[0]?.interaction.occurredAt ?? null;

  return {
    ...person,
    tags: tagRows.map((t) => t.name),
    lastInteractionAt,
    health: computeHealth({ cadenceDays: person.cadenceDays, lastInteractionAt, now }),
    timeline,
    reminders: reminderRows,
    introsGiven: Number(counts?.given ?? 0),
    introsReceived: Number(counts?.received ?? 0),
    companyRef: company ? { id: company.id, name: company.name, kind: company.kind, dealStage: company.archivedAt ? null : company.dealStage } : null,
    facts: await db
      .select({ id: memoryFacts.id, fact: memoryFacts.fact, sourceKind: memoryFacts.sourceKind, createdAt: memoryFacts.createdAt })
      .from(memoryFacts)
      .where(and(eq(memoryFacts.userId, userId), eq(memoryFacts.personId, id), isNull(memoryFacts.validTo)))
      .orderBy(desc(memoryFacts.createdAt)),
  };
}
