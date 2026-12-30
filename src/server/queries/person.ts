import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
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

/** Conversations dated to the same day are all stored at noon, so the one logged last comes first. */
const NEWEST_FIRST = [desc(interactions.occurredAt), desc(interactions.createdAt), asc(interactions.id)];

export async function getPerson(id: string, now = new Date()): Promise<PersonDetail | null> {
  const userId = await requireUserId();
  const db = getDb();
  const other = alias(people, "other");
  // The person introduced on their own conversations, and who made the introduction on someone else's.
  const talks = (link: typeof interactions.personId | typeof interactions.introducedPersonId, name: typeof link) =>
    db
      .select({ interaction: interactions, name: other.fullName })
      .from(interactions)
      .leftJoin(other, eq(other.id, name))
      .where(and(eq(link, id), eq(interactions.userId, userId)))
      .orderBy(...NEWEST_FIRST);

  // Read together: a person who is not the owner's leaves the rest unused.
  const [[found], tagRows, own, via, promises, reminderRows, facts] = await Promise.all([
    db
      .select({ person: people, company: { id: companies.id, name: companies.name, kind: companies.kind, dealStage: companies.dealStage, archivedAt: companies.archivedAt } })
      .from(people)
      .leftJoin(companies, and(eq(companies.id, people.companyId), eq(companies.userId, userId)))
      .where(and(eq(people.id, id), eq(people.userId, userId))),
    db.select({ name: tags.name }).from(personTags).innerJoin(tags, eq(tags.id, personTags.tagId)).where(eq(personTags.personId, id)).orderBy(asc(tags.name)),
    talks(interactions.personId, interactions.introducedPersonId),
    talks(interactions.introducedPersonId, interactions.personId),
    db
      .select({ promise: followUps })
      .from(followUps)
      .innerJoin(interactions, eq(interactions.id, followUps.interactionId))
      .where(and(eq(interactions.userId, userId), or(eq(interactions.personId, id), eq(interactions.introducedPersonId, id))))
      .orderBy(asc(followUps.dueAt), asc(followUps.id)),
    db.select().from(reminders).where(and(eq(reminders.personId, id), eq(reminders.userId, userId))).orderBy(asc(reminders.dueAt)),
    db
      .select({ id: memoryFacts.id, fact: memoryFacts.fact, sourceKind: memoryFacts.sourceKind, createdAt: memoryFacts.createdAt })
      .from(memoryFacts)
      .where(and(eq(memoryFacts.userId, userId), eq(memoryFacts.personId, id), isNull(memoryFacts.validTo)))
      .orderBy(desc(memoryFacts.createdAt)),
  ]);
  if (!found) return null;

  const { person, company } = found;
  const promisesOf = Map.groupBy(promises, (p) => p.promise.interactionId);
  const item = (i: Interaction, names: Pick<TimelineItem, "introducedPersonName" | "viaPersonName">): TimelineItem => ({ ...i, followUps: (promisesOf.get(i.id) ?? []).map((p) => p.promise), ...names });
  const theirIntro = (i: Interaction) => i.type === "intro" && i.introducedPersonId !== null && !i.byOwner;
  const lastInteractionAt = own[0]?.interaction.occurredAt ?? null;
  return {
    ...person,
    tags: tagRows.map((t) => t.name),
    lastInteractionAt,
    health: computeHealth({ cadenceDays: person.cadenceDays, lastInteractionAt, now }),
    timeline: [
      ...own.map((r) => item(r.interaction, { introducedPersonName: r.name, viaPersonName: null })),
      ...via.map((r) => item(r.interaction, { introducedPersonName: null, viaPersonName: r.name })),
    ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()),
    reminders: reminderRows,
    introsGiven: own.filter((r) => theirIntro(r.interaction)).length,
    introsReceived: via.filter((r) => theirIntro(r.interaction)).length,
    companyRef: company && { id: company.id, name: company.name, kind: company.kind, dealStage: company.archivedAt ? null : company.dealStage },
    facts,
  };
}
