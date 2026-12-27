"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, followUps, interactions, people } from "@/db/schema";
import type { CandidateState } from "@/domain/enums";
import { requireUserId } from "@/server/auth";
import { recordDealStage } from "@/server/company-helpers";
import { revalidateApp } from "@/server/revalidate";
import { followUpInput, interactionInput, uuid, type InteractionInput } from "@/server/validation";
import { z } from "zod";
import { UserError } from "@/server/user-error";

async function assertOwnsPerson(userId: string, personId: string): Promise<void> {
  const [row] = await getDb()
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!row) throw new UserError("Person not found");
}

/** What logging an intro gave a company (spec 0007 section 2): who sent it, and whether its deal started here. */
export interface SourcedByIntro {
  companyId: string;
  companyName: string;
  startedDeal: boolean;
}

/** A candidate an intro moved to introduced (spec 0008 section 1), and the state they were at. */
export interface IntroducedByIntro {
  candidateId: string;
  /** Who was introduced, to which company, for what. */
  name: string;
  companyId: string;
  company: string;
  title: string;
  from: CandidateState;
  /** Since when they were at `from`. */
  since: Date;
}

export async function logInteraction(raw: InteractionInput): Promise<{ id: string; sourced?: SourcedByIntro; introduced?: IntroducedByIntro[] }> {
  const userId = await requireUserId();
  const input = interactionInput.parse(raw);
  await assertOwnsPerson(userId, input.personId);
  if (input.introducedPersonId) {
    if (input.introducedPersonId === input.personId) throw new UserError("Cannot introduce a person to themselves");
    await assertOwnsPerson(userId, input.introducedPersonId);
  }
  const db = getDb();
  const { followUps: fus, ...fields } = input;
  const introducedPersonId = fields.type === "intro" ? fields.introducedPersonId ?? null : null;
  const { id, sourced, introduced } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(interactions)
      .values({ ...fields, userId, occurredAt: fields.occurredAt ?? new Date(), introducedPersonId })
      .returning({ id: interactions.id });
    if (fus.length) {
      await tx.insert(followUps).values(
        fus.map((f) => ({ userId, interactionId: row.id, description: f.description, dueAt: f.dueAt ?? null })),
      );
    }
    const occurredAt = fields.occurredAt ?? new Date();
    // An intro logged is an intro made (spec 0008 section 1): between someone put forward for an open ask and
    // anyone at the asking company, in either direction, it moves them to introduced, dated when it happened.
    // Being on an ask at all, at any state, says whose intro it was: the owner's, even when it was tapped as made first.
    const between = introducedPersonId
      ? await tx
          .select({
            candidateId: askCandidates.id,
            name: people.fullName,
            companyId: asks.companyId,
            company: companies.name,
            title: asks.title,
            status: asks.status,
            from: askCandidates.state,
            introducedAt: askCandidates.introducedAt,
            since: askCandidates.stateSince,
          })
          .from(askCandidates)
          .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId)))
          .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
          .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId)))
          .where(
            and(
              eq(askCandidates.userId, userId),
              sql`(
                (${askCandidates.personId} = ${input.personId} and ${asks.companyId} = (select p.company_id from people p where p.id = ${introducedPersonId} and p.user_id = ${userId}))
                or (${askCandidates.personId} = ${introducedPersonId} and ${asks.companyId} = (select p.company_id from people p where p.id = ${input.personId} and p.user_id = ${userId}))
              )`,
            ),
          )
          .for("update", { of: askCandidates })
      : [];
    if (between.length) await tx.update(interactions).set({ byOwner: true }).where(eq(interactions.id, row.id));
    // Someone ruled out who gets an intro after all is back in play. One who was introduced and then ruled out stays: this is that intro, written up late.
    const made = between.filter((m) => m.status === "open" && (m.from === "idea" || m.from === "asked" || (m.from === "no_fit" && m.introducedAt == null)));
    if (made.length) {
      const at = sql`least(${occurredAt.toISOString()}::timestamptz, now())`;
      await tx
        .update(askCandidates)
        .set({ state: "introduced", stateSince: at, introducedAt: sql`coalesce(${askCandidates.introducedAt}, ${at})`, updatedAt: new Date() })
        .where(and(eq(askCandidates.userId, userId), inArray(askCandidates.id, made.map((m) => m.candidateId))));
    }
    const introduced: IntroducedByIntro[] = made.map(({ candidateId, name, companyId, company, title, from, since }) => ({ candidateId, name, companyId, company, title, from, since }));
    // An intro to someone at a startup nobody is credited with: the introducer sent it, and it
    // enters the deal flow at New if it was not there (spec 0007 section 2). The row is locked
    // first, so a source or a deal that is already there is never replaced. The owner's own intro sent them nothing.
    const [target] = introducedPersonId && between.length === 0
      ? await tx
          .select({ id: companies.id, name: companies.name, dealStage: companies.dealStage })
          .from(companies)
          .where(
            and(
              eq(companies.userId, userId),
              eq(companies.kind, "startup"),
              isNull(companies.sourcePersonId),
              sql`${companies.id} = (select p.company_id from people p where p.id = ${introducedPersonId} and p.user_id = ${userId})`,
              // Someone introducing a colleague at their own company did not send the deal: it came in directly.
              sql`${companies.id} is distinct from (select p.company_id from people p where p.id = ${input.personId} and p.user_id = ${userId})`,
            ),
          )
          .for("update")
      : [];
    if (!target) return { id: row.id, sourced: undefined, introduced };
    const startedDeal = target.dealStage == null;
    await tx
      .update(companies)
      // The deal arrived when the intro was made, so its clock starts then: what was said since counts.
      .set({ sourcePersonId: input.personId, ...(startedDeal ? { dealStage: "new" as const, dealStageSince: occurredAt } : {}), updatedAt: new Date() })
      .where(eq(companies.id, target.id));
    if (startedDeal) await recordDealStage(tx, userId, target.id);
    const sourced: SourcedByIntro = { companyId: target.id, companyName: target.name, startedDeal };
    return { id: row.id, sourced, introduced };
  });
  revalidateApp([
    `/people/${input.personId}`,
    ...(introducedPersonId ? [`/people/${introducedPersonId}`] : []),
    ...(sourced ? ["/deals", "/companies", `/companies/${sourced.companyId}`] : []),
    ...(introduced.length ? ["/portfolio", ...new Set(introduced.map((i) => `/companies/${i.companyId}`))] : []),
  ]);
  return { id, ...(sourced ? { sourced } : {}), ...(introduced.length ? { introduced } : {}) };
}

const interactionPatch = interactionInput.omit({ personId: true, followUps: true }).partial();

export async function updateInteraction(id: string, raw: z.input<typeof interactionPatch>): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const patch = interactionPatch.parse(raw);
  if (patch.introducedPersonId) await assertOwnsPerson(userId, patch.introducedPersonId);
  const updated = await getDb()
    .update(interactions)
    .set(patch)
    .where(and(eq(interactions.id, id), eq(interactions.userId, userId)))
    .returning({ personId: interactions.personId });
  if (updated.length === 0) throw new UserError("Interaction not found");
  revalidateApp([`/people/${updated[0].personId}`]);
}

/** Deletes the interaction and, via cascade, its follow-ups (FR-9). */
export async function deleteInteraction(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const deleted = await getDb()
    .delete(interactions)
    .where(and(eq(interactions.id, id), eq(interactions.userId, userId)))
    .returning({ personId: interactions.personId });
  if (deleted.length === 0) throw new UserError("Interaction not found");
  revalidateApp([`/people/${deleted[0].personId}`]);
}

export async function addFollowUp(interactionId: string, raw: z.input<typeof followUpInput>): Promise<{ id: string }> {
  const userId = await requireUserId();
  uuid.parse(interactionId);
  const input = followUpInput.parse(raw);
  const db = getDb();
  const [owner] = await db
    .select({ personId: interactions.personId })
    .from(interactions)
    .where(and(eq(interactions.id, interactionId), eq(interactions.userId, userId)));
  if (!owner) throw new UserError("Interaction not found");
  const [row] = await db
    .insert(followUps)
    .values({ userId, interactionId, description: input.description, dueAt: input.dueAt ?? null })
    .returning({ id: followUps.id });
  revalidateApp([`/people/${owner.personId}`]);
  return { id: row.id };
}

export async function setFollowUpDone(id: string, done: boolean): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  await getDb()
    .update(followUps)
    .set({ completedAt: done ? new Date() : null })
    .where(and(eq(followUps.id, id), eq(followUps.userId, userId)));
  revalidateApp();
}
