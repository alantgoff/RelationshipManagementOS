"use server";

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { companies, dealMoves, people } from "@/db/schema";
import { TRACKING_DEFAULT_DAYS } from "@/domain/deal-steps";
import type { CompanyKind, DealStage } from "@/domain/enums";
import { addDays, localDate, safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { recordDealStage } from "@/server/company-helpers";
import type { Executor } from "@/server/people-helpers";
import { getSettings } from "@/server/queries/settings";
import { revalidateApp } from "@/server/revalidate";
import { companyInput, dealStageInput, dealStageOptions, uuid, type CompanyInput } from "@/server/validation";
import { UserError } from "@/server/user-error";

/**
 * Companies and their deals (spec 0007 sections 1 and 2). The company form
 * writes what a company is; a deal's stage, check-back date and pass reason
 * move only through the stage actions, so the stage rules live in one place.
 */

const owned = (id: string, userId: string) => and(eq(companies.id, id), eq(companies.userId, userId));

const revalidateCompany = (id: string) => revalidateApp(["/deals", "/companies", `/companies/${id}`]);

/** Only a startup, or a portfolio company once won, carries a deal. */
const carriesDeal = (kind: CompanyKind) => kind === "startup" || kind === "portfolio";

/**
 * Leaving Invested within this long puts a mistake right, so the company goes
 * back to what it was. Later it is a new round in a company the fund already
 * holds, which stays in the portfolio whatever becomes of the round.
 */
const WON_CORRECTION = "7 days";

/** Stages a one-tap move never leaves: the deal is settled. */
const SETTLED_DEAL_STAGES: readonly DealStage[] = ["won", "passed", "lost"];

/** Names are unique per owner, compared without case; an archived company still holds its name. */
async function assertNameFree(db: Executor, userId: string, name: string, exceptId?: string): Promise<void> {
  const [taken] = await db
    .select({ name: companies.name, archivedAt: companies.archivedAt })
    .from(companies)
    .where(
      and(
        eq(companies.userId, userId),
        sql`lower(${companies.name}) = lower(${name})`,
        exceptId ? ne(companies.id, exceptId) : undefined,
      ),
    );
  if (!taken) return;
  throw new UserError(
    taken.archivedAt
      ? `You already have a company called ${taken.name}. It is archived: restore it to use it again.`
      : `You already have a company called ${taken.name}.`,
  );
}

/**
 * Who sent a deal must be one of the owner's own people, and not someone at the
 * company itself: a founder who wrote in is a deal that came in directly.
 */
async function assertOwnsPerson(
  db: Executor,
  userId: string,
  personId: string | null | undefined,
  at?: { id: string; name: string; sourcePersonId?: string | null },
): Promise<void> {
  if (!personId) return;
  const [row] = await db
    .select({ id: people.id, fullName: people.fullName, companyId: people.companyId })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!row) throw new UserError("Person not found");
  // Whoever sent it may have joined the company since: that record stands until the owner changes it.
  if (at && row.companyId === at.id && personId !== at.sourcePersonId) {
    throw new UserError(`${row.fullName} works at ${at.name}. Leave "who sent it" empty for a deal that came to you directly.`);
  }
}

export async function createCompany(raw: CompanyInput): Promise<{ id: string }> {
  const userId = await requireUserId();
  const fields = companyInput.parse(raw);
  const db = getDb();
  await assertOwnsPerson(db, userId, fields.sourcePersonId);
  await assertNameFree(db, userId, fields.name);
  // The unique index has the last word, should the same name arrive twice at once.
  const [row] = await db
    .insert(companies)
    .values({ ...fields, userId })
    .onConflictDoNothing()
    .returning({ id: companies.id });
  if (!row) throw new UserError(`You already have a company called ${fields.name}.`);
  revalidateCompany(row.id);
  return { id: row.id };
}

/** Save the company form. A new name is written to everyone linked, so `people.company` keeps matching. */
export async function updateCompany(id: string, raw: CompanyInput): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const fields = companyInput.parse(raw);
  await getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ name: companies.name, dealStage: companies.dealStage, sourcePersonId: companies.sourcePersonId })
      .from(companies)
      .where(owned(id, userId))
      .for("update");
    if (!current) throw new UserError("Company not found");
    await assertOwnsPerson(tx, userId, fields.sourcePersonId, { id, name: current.name, sourcePersonId: current.sourcePersonId });
    if (current.dealStage && !carriesDeal(fields.kind)) {
      throw new UserError(
        `${current.name} is in your deal flow, so it stays a startup or a portfolio company. Remove the deal first to change that.`,
      );
    }
    await assertNameFree(tx, userId, fields.name, id);
    await tx.update(companies).set({ ...fields, updatedAt: new Date() }).where(owned(id, userId));
    if (current.name !== fields.name) {
      // Their own records were not edited, so `updated_at` stays.
      await tx
        .update(people)
        .set({ company: fields.name })
        .where(and(eq(people.companyId, id), eq(people.userId, userId)));
    }
  });
  revalidateCompany(id);
}

/** Hides the company from lists. Its people stay linked. */
export async function archiveCompany(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const archived = await getDb()
    .update(companies)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(owned(id, userId))
    .returning({ id: companies.id });
  if (archived.length === 0) throw new UserError("Company not found");
  revalidateCompany(id);
}

export async function restoreCompany(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const restored = await getDb()
    .update(companies)
    .set({ archivedAt: null, updatedAt: new Date() })
    .where(owned(id, userId))
    .returning({ id: companies.id });
  if (restored.length === 0) throw new UserError("Company not found");
  revalidateCompany(id);
}

/** The day to check back when tracking starts without one: TRACKING_DEFAULT_DAYS from today, where the owner is. */
async function defaultRevisitOn(): Promise<string> {
  const { timezone } = await getSettings();
  return addDays(localDate(new Date(), safeTimeZone(timezone)), TRACKING_DEFAULT_DAYS);
}

/**
 * What a write that stores `stage` sets (spec 0007 section 2). Everything that
 * depends on the stage the row holds is decided in SQL against that row, so a
 * resubmitted form or a second tab never restarts the clock or loses a date.
 */
async function stageWrite(stage: DealStage, opts: { revisitOn?: string | null; passReason?: string | null } = {}) {
  const tracking = stage === "tracking";
  const fallback = tracking && !opts.revisitOn ? await defaultRevisitOn() : null;
  // Tracking always has a day to check back: the one given, else the one it already has, else the default.
  const revisitOn = opts.revisitOn
    ? sql`${opts.revisitOn}::date`
    : sql`case when ${companies.dealStage} = 'tracking' then coalesce(${companies.revisitOn}, ${fallback}::date) else ${fallback}::date end`;
  return {
    dealStage: stage,
    dealStageSince: sql`case when ${companies.dealStage} is distinct from ${stage}::deal_stage then now() else ${companies.dealStageSince} end`,
    // Invested makes it a portfolio company; a deal on anything else makes that a startup. Leaving Invested
    // soon after (a mistaken tap put right) takes the label back off, unless it was portfolio before.
    kind:
      stage === "won"
        ? ("portfolio" as const)
        : sql`case when ${companies.dealStage} = 'won' and ${companies.kind} = 'portfolio' and ${companies.kindBeforeWon} is distinct from 'portfolio' and ${companies.dealStageSince} > now() - ${WON_CORRECTION}::interval then 'startup'::company_kind when ${companies.kind} in ('startup', 'portfolio') then ${companies.kind} else 'startup'::company_kind end`,
    kindBeforeWon: stage === "won" ? sql`case when ${companies.dealStage} is distinct from 'won' then ${companies.kind} else ${companies.kindBeforeWon} end` : null,
    // "They already know" belongs to the pass it was said of.
    passToldAt: sql`case when ${companies.dealStage} is distinct from ${stage}::deal_stage then null else ${companies.passToldAt} end`,
    revisitOn: tracking ? revisitOn : null,
    // Saving the same day again is not picking a new one.
    revisitSetAt: tracking
      ? sql`case when ${companies.dealStage} is distinct from 'tracking' or ${companies.revisitOn} is distinct from (${revisitOn}) then now() else ${companies.revisitSetAt} end`
      : null,
    // A reason belongs to a deal that ended. Given none, one that is already there stays.
    ...(stage === "passed" || stage === "lost"
      ? opts.passReason !== undefined
        ? { passReason: opts.passReason }
        : {}
      : { passReason: null }),
    updatedAt: new Date(),
  };
}

/**
 * Put a company at a deal stage, starting its deal if it has none. `revisitOn`
 * (YYYY-MM-DD) is kept only while tracking and `passReason` only on passed and
 * lost; the stage clock restarts only when the stage really changes. With
 * `from` (null for no deal) it moves only a deal still at that stage.
 */
export async function setDealStage(
  companyId: string,
  stage: DealStage,
  opts: { revisitOn?: string | null; passReason?: string | null; from?: DealStage | null } = {},
): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(companyId);
  const { from, ...rest } = opts;
  const write = await stageWrite(dealStageInput.parse(stage), dealStageOptions.parse(rest));
  const still = from === undefined ? undefined : from === null ? isNull(companies.dealStage) : eq(companies.dealStage, dealStageInput.parse(from));
  const updated = await getDb().transaction(async (tx) => {
    const rows = await tx.update(companies).set(write).where(and(owned(companyId, userId), still)).returning({ id: companies.id });
    if (rows.length > 0) await recordDealStage(tx, userId, companyId);
    return rows;
  });
  if (updated.length === 0) throw new UserError(from === undefined ? "Company not found" : "That deal has moved since you read this, so it was left where it is.");
  revalidateCompany(companyId);
}

/**
 * The next step's one-tap "Move to <stage>". Moves the deal from `from` to `to`
 * only while its stage is still `from`, so a tap on a stale page (another tab
 * already moved it) changes nothing; and it never moves a deal out of won,
 * passed or lost. Returns whether this call moved it and the stage it is at now.
 */
export async function advanceDealStage(
  companyId: string,
  from: DealStage,
  to: DealStage,
): Promise<{ moved: boolean; stage: DealStage | null }> {
  const userId = await requireUserId();
  uuid.parse(companyId);
  const fromStage = dealStageInput.parse(from);
  const toStage = dealStageInput.parse(to);
  const db = getDb();
  if (!SETTLED_DEAL_STAGES.includes(fromStage) && fromStage !== toStage) {
    // One statement: the stage is compared and changed together, so two taps cannot both move it.
    const write = await stageWrite(toStage);
    const moved = await db.transaction(async (tx) => {
      const rows = await tx
        .update(companies)
        .set(write)
        .where(and(owned(companyId, userId), eq(companies.dealStage, fromStage)))
        .returning({ id: companies.id });
      if (rows.length > 0) await recordDealStage(tx, userId, companyId);
      return rows;
    });
    if (moved.length > 0) {
      revalidateCompany(companyId);
      return { moved: true, stage: toStage };
    }
  }
  const [row] = await db.select({ dealStage: companies.dealStage }).from(companies).where(owned(companyId, userId));
  if (!row) throw new UserError("Company not found");
  return { moved: false, stage: row.dealStage };
}

/** Take the company out of the deal flow. The company, who sent it and what it is raising stay. */
export async function clearDeal(companyId: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(companyId);
  await getDb().transaction(async (tx) => {
    const [before] = await tx.select({ dealStage: companies.dealStage }).from(companies).where(owned(companyId, userId)).for("update");
    if (!before) throw new UserError("Company not found");
    await tx
      .update(companies)
      .set({ dealStage: null, dealStageSince: null, revisitOn: null, revisitSetAt: null, kindBeforeWon: null, passReason: null, passToldAt: null, updatedAt: new Date() })
      .where(owned(companyId, userId));
    if (before.dealStage) await tx.insert(dealMoves).values({ userId, companyId, stage: null, at: sql`now()` }).onConflictDoNothing();
  });
  revalidateCompany(companyId);
}

/**
 * The next step's one-tap "Already told them": the founder knows it is a pass,
 * so the step asking to tell them stops. Does nothing unless the deal is still
 * at Passed, so a tap on a stale page changes nothing.
 */
export async function markPassTold(companyId: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(companyId);
  const db = getDb();
  const told = await db
    .update(companies)
    .set({ passToldAt: sql`coalesce(${companies.passToldAt}, now())`, updatedAt: new Date() })
    .where(and(owned(companyId, userId), eq(companies.dealStage, "passed")))
    .returning({ id: companies.id });
  if (told.length === 0) {
    const [row] = await db.select({ id: companies.id }).from(companies).where(owned(companyId, userId));
    if (!row) throw new UserError("Company not found");
  }
  revalidateCompany(companyId);
}

/** Record who sent the deal, or clear it with null. */
export async function setDealSource(companyId: string, personId: string | null): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(companyId);
  if (personId !== null) uuid.parse(personId);
  const db = getDb();
  const [company] = await db.select({ id: companies.id, name: companies.name }).from(companies).where(owned(companyId, userId));
  if (!company) throw new UserError("Company not found");
  await assertOwnsPerson(db, userId, personId, company);
  const updated = await db
    .update(companies)
    .set({ sourcePersonId: personId, updatedAt: new Date() })
    .where(owned(companyId, userId))
    .returning({ id: companies.id });
  if (updated.length === 0) throw new UserError("Company not found");
  revalidateCompany(companyId);
}
