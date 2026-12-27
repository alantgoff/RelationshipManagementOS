import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, dealMoves, followUps, interactions, people } from "@/db/schema";
import type { AskStatus, CandidateState, DealStage, InteractionType } from "@/domain/enums";
import type { FeatureFlags } from "@/domain/progression";
import { requireUserId } from "@/server/auth";
import { getCompany, type CompanyDetail } from "./companies";

/**
 * What a company's or a deal's panel reads beyond its page (spec 0009 section
 * 3). Owner-scoped through requireUserId(), as every read here is.
 */

export interface Talk {
  id: string;
  type: InteractionType;
  at: Date;
  summary: string;
  notes: string | null;
  personName: string;
  introducedName: string | null;
  promises: { description: string; done: boolean }[];
}

export interface CompanyHistory {
  detail: CompanyDetail;
  /** Conversations with anyone there, and intros to anyone there. */
  talks: Talk[];
  moves: { id: string; stage: DealStage | null; at: Date }[];
  asks: {
    id: string;
    title: string;
    detail: string | null;
    status: AskStatus;
    openedAt: Date;
    closedAt: Date | null;
    people: { id: string; name: string; state: CandidateState; introducedAt: Date | null }[];
  }[];
}

export async function companyHistory(id: string, features: FeatureFlags, now = new Date()): Promise<CompanyHistory | null> {
  const userId = await requireUserId();
  const detail = await getCompany(id, features, now);
  if (!detail) return null;
  const db = getDb();
  const introduced = alias(people, "introduced");
  const [talks, moves, asked, on] = await Promise.all([
    db
      .select({
        id: interactions.id,
        type: interactions.type,
        at: interactions.occurredAt,
        summary: interactions.summary,
        notes: interactions.notes,
        personName: people.fullName,
        introducedName: introduced.fullName,
      })
      .from(interactions)
      .innerJoin(people, and(eq(people.id, interactions.personId), eq(people.userId, userId)))
      .leftJoin(introduced, and(eq(introduced.id, interactions.introducedPersonId), eq(introduced.userId, userId)))
      .where(and(eq(interactions.userId, userId), sql`(${people.companyId} = ${id} or ${introduced.companyId} = ${id})`)),
    db.select({ id: dealMoves.id, stage: dealMoves.stage, at: dealMoves.at }).from(dealMoves).where(and(eq(dealMoves.companyId, id), eq(dealMoves.userId, userId))),
    db.select().from(asks).where(and(eq(asks.companyId, id), eq(asks.userId, userId))).orderBy(asc(asks.openedAt), asc(asks.id)),
    db
      .select({ askId: askCandidates.askId, id: askCandidates.id, name: people.fullName, state: askCandidates.state, introducedAt: askCandidates.introducedAt })
      .from(askCandidates)
      .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.companyId, id)))
      .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId)))
      .where(eq(askCandidates.userId, userId))
      .orderBy(asc(people.fullName), asc(askCandidates.id)),
  ]);
  const promises = talks.length
    ? await db
        .select({ interactionId: followUps.interactionId, description: followUps.description, completedAt: followUps.completedAt })
        .from(followUps)
        .where(and(eq(followUps.userId, userId), inArray(followUps.interactionId, talks.map((t) => t.id))))
        .orderBy(asc(followUps.dueAt), asc(followUps.id))
    : [];
  return {
    detail,
    talks: talks.map((t) => ({ ...t, promises: promises.filter((p) => p.interactionId === t.id).map((p) => ({ description: p.description, done: p.completedAt != null })) })),
    moves,
    asks: asked.map((a) => ({ id: a.id, title: a.title, detail: a.detail, status: a.status, openedAt: a.openedAt, closedAt: a.closedAt, people: on.filter((c) => c.askId === a.id) })),
  };
}

/** The companies this person was introduced to for an ask, and when. */
export async function introducedFor(personId: string): Promise<{ id: string; company: string; title: string; at: Date }[]> {
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ id: askCandidates.id, company: companies.name, title: asks.title, at: askCandidates.introducedAt })
    .from(askCandidates)
    .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
    .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId)))
    .where(and(eq(askCandidates.userId, userId), eq(askCandidates.personId, personId), inArray(askCandidates.state, ["introduced", "helped"])));
  return rows.flatMap((r) => (r.at ? [{ ...r, at: r.at }] : []));
}
