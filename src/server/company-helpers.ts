import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { companies, dealMoves, people } from "@/db/schema";
import type { CompanyKind, DealStage, Role } from "@/domain/enums";
import { requireUserId } from "@/server/auth";
import type { Executor } from "@/server/people-helpers";
import { UserError } from "@/server/user-error";

/**
 * Companies are linked wherever a company name is written (spec 0007 section 1).
 * The writes here are not server actions: their callers have already settled
 * who the owner is and run them inside their own transaction.
 */

/** The kind a company takes from the people written on it: a founder first, then an LP, then an investor. */
export function kindForRoles(roles: readonly Role[]): CompanyKind {
  if (roles.includes("founder")) return "startup";
  if (roles.includes("prospective_lp") || roles.includes("committed_lp")) return "lp";
  if (roles.includes("co_investor")) return "investor";
  return "other";
}

/**
 * The owner's company of this name (compared without case, trimmed), created
 * with `hintKind` when they have none. Returns null for an empty name. The
 * returned name is the company's own spelling: write it to `people.company`.
 *
 * A company's kind is never changed by linking a person, except from Other: a
 * company typed before anyone there had a role is still "other", and takes
 * `hintKind` once a person's roles say what it is.
 */
export async function linkCompany(
  db: Executor,
  userId: string,
  name: string | null | undefined,
  hintKind: CompanyKind = "other",
): Promise<{ id: string; name: string } | null> {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  // Insert first and let the unique index decide: two writes of a new name at once make one company,
  // and a company that is already there keeps its spelling.
  await db.insert(companies).values({ userId, name: trimmed, kind: hintKind }).onConflictDoNothing();
  const named = and(eq(companies.userId, userId), sql`lower(${companies.name}) = lower(${trimmed})`);
  if (hintKind !== "other") {
    await db.update(companies).set({ kind: hintKind, updatedAt: new Date() }).where(and(named, eq(companies.kind, "other")));
  }
  const [row] = await db.select({ id: companies.id, name: companies.name }).from(companies).where(named);
  return row ?? null;
}

/**
 * A person's roles changed without their company being typed again (an LP
 * stage set from their page adds an LP role): a company still at Other takes
 * the kind those roles imply, exactly as linking does.
 */
export async function kindFromRoles(db: Executor, userId: string, personId: string, roles: readonly Role[]): Promise<void> {
  const kind = kindForRoles(roles);
  if (kind === "other") return;
  await db
    .update(companies)
    .set({ kind, updatedAt: new Date() })
    .where(
      and(
        eq(companies.userId, userId),
        eq(companies.kind, "other"),
        sql`${companies.id} = (select ${people.companyId} from ${people} where ${people.id} = ${personId} and ${people.userId} = ${userId})`,
      ),
    );
}

/** Names are unique per owner, compared without case; an archived company still holds its name. */
export async function assertNameFree(db: Executor, userId: string, name: string, exceptId?: string): Promise<void> {
  const [taken] = await db
    .select({ name: companies.name, archivedAt: companies.archivedAt })
    .from(companies)
    .where(and(eq(companies.userId, userId), sql`lower(${companies.name}) = lower(${name})`, exceptId ? ne(companies.id, exceptId) : undefined));
  if (!taken) return;
  throw new UserError(`You already have a company called ${taken.name}.${taken.archivedAt ? " It is archived: restore it to use it again." : ""}`);
}

/**
 * Rename the company this person is linked to, for everyone there: the owner
 * said the company itself has a new name, so it keeps its deal, who sent it,
 * its notes and its people. Only ever on the owner's word, never inferred from
 * a changed name. Does nothing for someone with no company, or when the name
 * is already the company's own. A name another of the owner's companies holds
 * is refused in the company form's words.
 */
export async function renameLinkedCompany(db: Executor, userId: string, personId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  const [person] = await db
    .select({ companyId: people.companyId })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!person?.companyId) return;
  const owned = and(eq(companies.id, person.companyId), eq(companies.userId, userId));
  const [current] = await db.select({ name: companies.name }).from(companies).where(owned).for("update");
  if (!current || current.name === trimmed) return;
  await assertNameFree(db, userId, trimmed, person.companyId);
  await db.update(companies).set({ name: trimmed, updatedAt: new Date() }).where(owned);
  // Everyone there carries the name too. Their own records were not edited, so `updated_at` stays.
  await db
    .update(people)
    .set({ company: trimmed })
    .where(and(eq(people.companyId, person.companyId), eq(people.userId, userId)));
}

/**
 * Add the stage a deal is at now to its history (spec 0009), dated by its own
 * clock. Call it in the transaction that wrote the stage. A stage saved again
 * keeps its clock, so it adds nothing.
 */
export async function recordDealStage(db: Executor, userId: string, companyId: string): Promise<void> {
  const [row] = await db
    .select({ stage: companies.dealStage, at: sql`${companies.dealStageSince}::text` })
    .from(companies)
    .where(and(eq(companies.id, companyId), eq(companies.userId, userId)));
  // The clock is copied as text: a Date would round it, and the undo finds the move by it.
  if (row?.stage && row.at) await db.insert(dealMoves).values({ userId, companyId, stage: row.stage, at: sql`${row.at}::timestamptz` }).onConflictDoNothing();
}

/** Take a move back out of the history, when what made it is undone. `at` may have been rounded to the millisecond. */
export async function forgetDealStage(db: Executor, userId: string, companyId: string, at: Date): Promise<void> {
  await db.delete(dealMoves).where(and(eq(dealMoves.companyId, companyId), eq(dealMoves.userId, userId), sql`date_trunc('milliseconds', ${dealMoves.at}) = ${at.toISOString()}::timestamptz`));
}

/** Take a deal that should never have started out of the history: its first move, and its being taken out just now. */
export async function forgetDeal(db: Executor, userId: string, companyId: string, startedAt: Date): Promise<void> {
  await forgetDealStage(db, userId, companyId, startedAt);
  const [last] = await db
    .select({ id: dealMoves.id, stage: dealMoves.stage })
    .from(dealMoves)
    .where(and(eq(dealMoves.companyId, companyId), eq(dealMoves.userId, userId)))
    .orderBy(desc(dealMoves.at))
    .limit(1);
  if (last && last.stage === null) await db.delete(dealMoves).where(eq(dealMoves.id, last.id));
}

/** A deal still being worked: the ones a founder's move would strand. */
const WORKED: DealStage[] = ["new", "met", "diligence", "partner_meeting", "term_sheet", "tracking"];

/**
 * The deal that would be left with nobody attached if this person moved to
 * another company: they are the only one there who is not archived. Null when
 * there is no such deal. The form and the assistant both say so before or as
 * it happens, since a deal with nobody attached has no next step.
 */
export async function dealLeftBehind(personId: string): Promise<{ company: string; stage: DealStage } | null> {
  const userId = await requireUserId();
  const [row] = await getDb()
    .select({ company: companies.name, stage: companies.dealStage })
    .from(people)
    .innerJoin(companies, and(eq(companies.id, people.companyId), eq(companies.userId, userId), isNull(companies.archivedAt), inArray(companies.dealStage, WORKED)))
    .where(
      and(
        eq(people.id, personId),
        eq(people.userId, userId),
        isNull(people.archivedAt),
        sql`not exists (select 1 from people other where other.company_id = ${companies.id} and other.user_id = ${userId} and other.id <> ${personId} and other.archived_at is null)`,
      ),
    );
  return row?.stage ? { company: row.company, stage: row.stage } : null;
}

/**
 * The owner's company this person is at, or would be at under `name`, when its
 * kind is still Other: the one a write of their roles may turn into something
 * else. Read before the write, so an undo knows what to put back.
 */
export async function companyAtOther(personId: string, name?: string | null): Promise<string | null> {
  const userId = await requireUserId();
  const which = name?.trim()
    ? sql`lower(${companies.name}) = lower(${name.trim()})`
    : sql`${companies.id} = (select ${people.companyId} from ${people} where ${people.id} = ${personId} and ${people.userId} = ${userId})`;
  const [row] = await getDb()
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.userId, userId), eq(companies.kind, "other"), which));
  return row?.id ?? null;
}

/** The kind a company has now, or null when it is not the owner's. */
export async function companyKind(id: string): Promise<CompanyKind | null> {
  const userId = await requireUserId();
  const [row] = await getDb().select({ kind: companies.kind }).from(companies).where(and(eq(companies.id, id), eq(companies.userId, userId)));
  return row?.kind ?? null;
}

/**
 * Put a company back to Other after the roles that said otherwise were taken
 * back, only while it is still the kind they gave it and no deal has started.
 */
export async function backToOther(id: string, from: CompanyKind): Promise<void> {
  const userId = await requireUserId();
  await getDb()
    .update(companies)
    .set({ kind: "other", updatedAt: new Date() })
    .where(and(eq(companies.id, id), eq(companies.userId, userId), eq(companies.kind, from), isNull(companies.dealStage)));
}

/**
 * Every name the owner's companies hold, by name. Archived ones are included
 * because an archived company still holds its name. For the Company box on a
 * person: what to suggest, and what a changed name is compared with.
 */
export async function listCompanyNames(): Promise<{ name: string; archived: boolean }[]> {
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ name: companies.name, archivedAt: companies.archivedAt })
    .from(companies)
    .where(eq(companies.userId, userId));
  return rows.map((r) => ({ name: r.name, archived: r.archivedAt !== null })).sort((a, b) => a.name.localeCompare(b.name));
}
