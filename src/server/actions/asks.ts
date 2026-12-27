"use server";

import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, people } from "@/db/schema";
import { COMPANY_KIND_LABELS, type CandidateState } from "@/domain/enums";
import { requireUserId } from "@/server/auth";
import { revalidateApp } from "@/server/revalidate";
import { askFields, askInput, candidateNote, candidateStateInput, uuid, type AskFields, type AskInput } from "@/server/validation";
import { UserError } from "@/server/user-error";

/**
 * What companies ask for, and who might help (spec 0008 section 1). Every
 * write names the owner on the ask, the company and the person, so nothing
 * here can reach another owner's rows.
 */

const revalidateAsk = (companyId: string, personId?: string) =>
  revalidateApp(["/portfolio", "/deals", "/companies", `/companies/${companyId}`, ...(personId ? [`/people/${personId}`] : [])]);

/** The owner's ask, with the company it belongs to. */
async function ownedAsk(userId: string, askId: string) {
  const [row] = await getDb()
    .select({ id: asks.id, status: asks.status, title: asks.title, companyId: companies.id, company: companies.name })
    .from(asks)
    .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId)))
    .where(and(eq(asks.id, askId), eq(asks.userId, userId)));
  if (!row) throw new UserError("Ask not found");
  return row;
}

/** Take on something a company needs. Only a startup or a portfolio company carries asks. */
export async function createAsk(raw: AskInput): Promise<{ id: string }> {
  const userId = await requireUserId();
  const input = askInput.parse(raw);
  const db = getDb();
  const [company] = await db
    .select({ id: companies.id, name: companies.name, kind: companies.kind, archivedAt: companies.archivedAt })
    .from(companies)
    .where(and(eq(companies.id, input.companyId), eq(companies.userId, userId)));
  if (!company) throw new UserError("Company not found");
  if (company.archivedAt) throw new UserError(`${company.name} is archived. Restore it to take on an ask.`);
  if (company.kind !== "startup" && company.kind !== "portfolio") {
    throw new UserError(`An ask belongs to a startup or a portfolio company, and ${company.name} is down as ${COMPANY_KIND_LABELS[company.kind]}. Change that on the company first.`);
  }
  const [row] = await db
    .insert(asks)
    .values({ userId, companyId: company.id, kind: input.kind, title: input.title, detail: input.detail ?? null })
    .returning({ id: asks.id });
  revalidateAsk(company.id);
  return row;
}

export async function updateAsk(id: string, raw: AskFields): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const input = askFields.parse(raw);
  const ask = await ownedAsk(userId, id);
  await getDb()
    .update(asks)
    .set({ kind: input.kind, title: input.title, detail: input.detail ?? null, updatedAt: new Date() })
    .where(and(eq(asks.id, id), eq(asks.userId, userId)));
  revalidateAsk(ask.companyId);
}

/**
 * Close an ask: done (it was answered) or dropped (it no longer matters). Its
 * candidates stay as the record of who was asked. The day it closed is kept
 * when only the outcome is corrected.
 */
export async function closeAsk(id: string, outcome: "done" | "dropped"): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  if (outcome !== "done" && outcome !== "dropped") throw new UserError("An ask closes as done or dropped");
  const ask = await ownedAsk(userId, id);
  await getDb()
    .update(asks)
    .set({ status: outcome, closedAt: sql`coalesce(${asks.closedAt}, now())`, updatedAt: new Date() })
    .where(and(eq(asks.id, id), eq(asks.userId, userId)));
  revalidateAsk(ask.companyId);
}

/** Open a closed ask again. It keeps the day it was taken on: that is how long the company has waited. */
export async function reopenAsk(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const ask = await ownedAsk(userId, id);
  await getDb().update(asks).set({ status: "open", closedAt: null, updatedAt: new Date() }).where(and(eq(asks.id, id), eq(asks.userId, userId)));
  revalidateAsk(ask.companyId);
}

/**
 * Put someone forward for an ask, as an idea. One row per ask and person:
 * adding someone twice changes nothing. Nobody at the company itself, and
 * nobody archived, can be put forward.
 */
export async function addCandidate(askId: string, personId: string, note?: string | null): Promise<{ id: string }> {
  const userId = await requireUserId();
  uuid.parse(askId);
  uuid.parse(personId);
  const said = candidateNote.parse(note) ?? null;
  const ask = await ownedAsk(userId, askId);
  if (ask.status !== "open") throw new UserError(`"${ask.title}" is closed. Reopen it to add someone.`);
  const db = getDb();
  const [person] = await db
    .select({ id: people.id, fullName: people.fullName, companyId: people.companyId, archivedAt: people.archivedAt })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!person) throw new UserError("Person not found");
  if (person.archivedAt) throw new UserError(`${person.fullName} is archived. Restore them to put them forward.`);
  if (person.companyId === ask.companyId) throw new UserError(`${person.fullName} works at ${ask.company}. An ask is for someone outside the company.`);
  await db.insert(askCandidates).values({ userId, askId, personId, note: said }).onConflictDoNothing();
  const [row] = await db
    .select({ id: askCandidates.id })
    .from(askCandidates)
    .where(and(eq(askCandidates.askId, askId), eq(askCandidates.personId, personId), eq(askCandidates.userId, userId)));
  revalidateAsk(ask.companyId, personId);
  return row;
}

/** The owner's candidate row, with the company its ask belongs to. */
async function ownedCandidate(userId: string, candidateId: string) {
  const [row] = await getDb()
    .select({ id: askCandidates.id, state: askCandidates.state, personId: askCandidates.personId, companyId: asks.companyId })
    .from(askCandidates)
    .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
    .where(and(eq(askCandidates.id, candidateId), eq(askCandidates.userId, userId)));
  return row ?? null;
}

/**
 * Move a candidate from the state the page showed (`from`) to `to`. The row
 * moves only while it is still at `from`, so a tap on a stale page (another
 * tab, or an intro logged since, already moved them) changes nothing. Returns
 * whether this call moved them and the state they are at now; null when the
 * candidate is gone.
 *
 * The day the intro was made is set the first time they reach introduced (or
 * helped, which takes an intro), kept as they move on, and cleared when they
 * are put back to idea or asked: that undoes a mistaken tap. Put back to
 * introduced, they have been there since that day, not since the tap.
 */
export async function setCandidateState(candidateId: string, from: CandidateState, to: CandidateState): Promise<{ moved: boolean; state: CandidateState | null }> {
  const userId = await requireUserId();
  uuid.parse(candidateId);
  const fromState = candidateStateInput.parse(from);
  const toState = candidateStateInput.parse(to);
  const row = await ownedCandidate(userId, candidateId);
  if (!row) return { moved: false, state: null };
  if (row.state !== fromState || fromState === toState) return { moved: false, state: row.state };
  const introducedAt =
    toState === "idea" || toState === "asked" ? null : toState === "no_fit" ? sql`${askCandidates.introducedAt}` : sql`coalesce(${askCandidates.introducedAt}, now())`;
  const stateSince = toState === "introduced" ? sql`coalesce(${askCandidates.introducedAt}, now())` : sql`now()`;
  const moved = await getDb()
    .update(askCandidates)
    .set({ state: toState, stateSince, introducedAt, updatedAt: new Date() })
    .where(and(eq(askCandidates.id, candidateId), eq(askCandidates.userId, userId), eq(askCandidates.state, fromState)))
    .returning({ id: askCandidates.id });
  if (moved.length === 0) {
    const now = await ownedCandidate(userId, candidateId);
    return { moved: false, state: now?.state ?? null };
  }
  revalidateAsk(row.companyId, row.personId);
  return { moved: true, state: toState };
}

/**
 * Take someone off an ask altogether: they were added by mistake. Only while
 * they are still an idea. Once asked or introduced they are part of the record,
 * so a tap on a stale page removes nothing and returns where they are now.
 */
export async function removeCandidate(candidateId: string): Promise<{ removed: boolean; state: CandidateState | null }> {
  const userId = await requireUserId();
  uuid.parse(candidateId);
  const row = await ownedCandidate(userId, candidateId);
  if (!row) return { removed: false, state: null };
  const gone = await getDb()
    .delete(askCandidates)
    .where(and(eq(askCandidates.id, candidateId), eq(askCandidates.userId, userId), eq(askCandidates.state, "idea")))
    .returning({ id: askCandidates.id });
  if (gone.length === 0) return { removed: false, state: (await ownedCandidate(userId, candidateId))?.state ?? null };
  revalidateAsk(row.companyId, row.personId);
  return { removed: true, state: null };
}
