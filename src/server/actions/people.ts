"use server";

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { askCandidates, companies, interactions, people, personTags, reminders } from "@/db/schema";
import { LP_STAGES, type CandidateState, type DealSourceQuality, type LpStage, type Role } from "@/domain/enums";
import { requireUserId } from "@/server/auth";
import { kindForRoles, kindFromRoles, linkCompany, renameLinkedCompany } from "@/server/company-helpers";
import { cadenceClock, normalizePerson, upsertTags, type Executor } from "@/server/people-helpers";
import { getCadenceOverrides } from "@/server/queries/settings";
import { revalidateApp } from "@/server/revalidate";
import { newPersonInput, personInput, uuid, type PersonInput } from "@/server/validation";
import { UserError } from "@/server/user-error";
import { companyKey } from "@/lib/company-name";

async function setPersonTags(db: Executor, userId: string, personId: string, names: string[]): Promise<void> {
  const ids = await upsertTags(db, userId, names);
  await db.delete(personTags).where(eq(personTags.personId, personId));
  if (ids.length) await db.insert(personTags).values(ids.map((tagId) => ({ personId, tagId })));
}

/**
 * `lp_stage_since` for a write that stores `stage` (spec 0005): restarted only when
 * the stage really changes, cleared with it. Decided in SQL against the stage the
 * row holds, so a resubmitted form or a commitment-only edit never resets the clock.
 */
function stageClock(stage: LpStage | null) {
  if (stage === null) return null;
  return sql`case when ${people.lpStage} is distinct from ${stage}::lp_stage then now() else ${people.lpStageSince} end`;
}

export async function createPerson(raw: PersonInput): Promise<{ id: string }> {
  const userId = await requireUserId();
  const parsed = normalizePerson(newPersonInput.parse(raw), await getCadenceOverrides());
  const { tags: tagNames, ...fields } = parsed;
  // One transaction, so a person who fails to save leaves no company behind.
  const id = await getDb().transaction(async (tx) => {
    const employer = await linkCompany(tx, userId, fields.company, kindForRoles(fields.roles));
    const [row] = await tx
      .insert(people)
      .values({
        ...fields,
        company: employer?.name ?? null,
        companyId: employer?.id ?? null,
        userId,
        cadenceSetAt: sql`now()`,
        lpStageSince: fields.lpStage ? sql`now()` : null,
      })
      .returning({ id: people.id });
    await setPersonTags(tx, userId, row.id, tagNames);
    return row.id;
  });
  revalidateApp();
  return { id };
}

/**
 * Save the person form. A changed company name links them to the company of
 * that name, creating it when the owner has none: a move. Only with
 * `companyChange: "rename"` is the company they are linked to renamed instead,
 * for everyone there, so a corrected spelling keeps the deal where it is.
 *
 * `companyWas` is the name the form opened with. Someone may have been moved,
 * or their company renamed, in another tab or by text since: a form that did
 * not touch the company leaves it as it now is, and a rename meant for one
 * company is refused rather than given to another.
 */
export async function updatePerson(id: string, raw: PersonInput): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  const parsed = normalizePerson(personInput.parse(raw), await getCadenceOverrides());
  const { tags: tagNames, companyChange, companyWas, ...given } = parsed;
  const untouched = companyWas !== undefined && !companyChange && (given.company ?? "") === (companyWas ?? "");
  const fields = untouched ? { ...given, company: undefined } : given;
  const rename = companyChange === "rename" && fields.company != null;
  await getDb().transaction(async (tx) => {
    if (rename && companyWas) await assertStillAt(tx, userId, id, companyWas);
    // Renamed first, so the link below finds the same company under its new name.
    if (rename) await renameLinkedCompany(tx, userId, id, fields.company!);
    // A form without a company field leaves the name and its link alone; a cleared name clears both.
    const employer =
      fields.company === undefined ? undefined : await linkCompany(tx, userId, fields.company, kindForRoles(fields.roles));
    const updated = await tx
      .update(people)
      .set({
        ...fields,
        ...(employer !== undefined ? { company: employer?.name ?? null, companyId: employer?.id ?? null } : {}),
        cadenceSetAt: cadenceClock(fields.cadenceDays ?? null),
        // The clock follows the stage this write stores; a form without a stage field leaves both alone.
        ...(fields.lpStage !== undefined ? { lpStageSince: stageClock(fields.lpStage) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(people.id, id), eq(people.userId, userId)))
      .returning({ id: people.id });
    // Thrown inside the transaction, so a company linked for someone else's record is not kept.
    if (updated.length === 0) throw new UserError("Person not found");
    // Roles given on a form that left the company alone still say what an Other company is.
    if (employer === undefined) await kindFromRoles(tx, userId, id, fields.roles);
    await setPersonTags(tx, userId, id, tagNames);
  });
  revalidateApp(rename ? [`/people/${id}`, "/deals", "/companies"] : [`/people/${id}`]);
}

/** The person is still at the company the form named; otherwise what the owner asked for was about another one. */
async function assertStillAt(db: Executor, userId: string, personId: string, name: string): Promise<void> {
  const [row] = await db
    .select({ fullName: people.fullName, company: people.company })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!row) throw new UserError("Person not found");
  if (companyKey(row.company ?? "") !== companyKey(name)) {
    throw new UserError(`${row.fullName}'s company has changed since you opened this page. Reload it to see where they are.`);
  }
}

/**
 * Any LP stage makes someone a prospective LP (unless already an LP); committed adds committed_lp.
 * Leaving Committed (`from`: a mistaken choice put right) takes that role back off someone who is a
 * prospective LP too. On its own it stays: it may be the role the owner gave them, and without an LP
 * role they would leave the LP board, and the picker that did it would leave their page.
 */
function withLpRoles(current: Role[], stage: LpStage | null, from?: LpStage | null): Role[] {
  const undone = from === "committed" && stage !== "committed" && current.includes("prospective_lp");
  const roles = undone ? current.filter((r) => r !== "committed_lp") : [...current];
  if (stage && !roles.includes("prospective_lp") && !roles.includes("committed_lp")) roles.push("prospective_lp");
  if (stage === "committed" && !roles.includes("committed_lp")) roles.push("committed_lp");
  return roles;
}

/**
 * Set a person's LP stage, and optionally their commitment in whole USD.
 * Setting a stage on someone without an LP role adds `prospective_lp`;
 * `committed` also adds `committed_lp`. The stage clock restarts only when
 * the stage changes, so a commitment-only edit keeps it.
 */
export async function setLpStage(id: string, stage: LpStage | null, commitmentUsd?: number | null): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  if (commitmentUsd != null && (!Number.isFinite(commitmentUsd) || commitmentUsd < 0)) {
    throw new UserError("Commitment must be a positive amount");
  }
  const db = getDb();
  const [row] = await db
    .select({ roles: people.roles, lpStage: people.lpStage })
    .from(people)
    .where(and(eq(people.id, id), eq(people.userId, userId)));
  if (!row) throw new UserError("Person not found");
  const roles = withLpRoles(row.roles, stage, row.lpStage);
  await db
    .update(people)
    .set({
      lpStage: stage,
      lpStageSince: stageClock(stage),
      roles,
      ...(commitmentUsd !== undefined ? { lpCommitmentUsd: commitmentUsd === null ? null : Math.round(commitmentUsd) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(people.id, id), eq(people.userId, userId)));
  await kindFromRoles(db, userId, id, roles);
  revalidateApp([`/people/${id}`]);
}

/** Stages a one-tap step never moves anyone out of: their raise is settled. */
const SETTLED_LP_STAGES: readonly LpStage[] = ["committed", "passed"];
const lpStageInput = z.enum(LP_STAGES);

/**
 * The next step's one-tap "Move to <stage>" (spec 0004). Moves the person from
 * `from` to `to` only while their stage is still `from`, so a tap on a stale
 * page (another tab, or the agent, already moved them) changes nothing; and it
 * never moves anyone out of committed or passed. Roles follow setLpStage's rules.
 * Returns whether this call moved them and the stage they are at now.
 */
export async function advanceLpStage(
  id: string,
  from: LpStage,
  to: LpStage,
): Promise<{ moved: boolean; stage: LpStage | null }> {
  const userId = await requireUserId();
  uuid.parse(id);
  const fromStage = lpStageInput.parse(from);
  const toStage = lpStageInput.parse(to);
  const owned = and(eq(people.id, id), eq(people.userId, userId));
  const result = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ roles: people.roles, lpStage: people.lpStage })
      .from(people)
      .where(owned)
      .for("update");
    if (!row) throw new UserError("Person not found");
    if (row.lpStage !== fromStage || SETTLED_LP_STAGES.includes(fromStage) || fromStage === toStage) {
      return { moved: false, stage: row.lpStage };
    }
    const roles = withLpRoles(row.roles, toStage);
    await tx
      .update(people)
      .set({ lpStage: toStage, lpStageSince: sql`now()`, roles, updatedAt: new Date() })
      .where(and(owned, eq(people.lpStage, fromStage)));
    await kindFromRoles(tx, userId, id, roles);
    return { moved: true, stage: toStage };
  });
  if (result.moved) revalidateApp([`/people/${id}`]);
  return result;
}

export async function setDealSourceQuality(id: string, quality: DealSourceQuality | null): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  await getDb()
    .update(people)
    .set({ dealSourceQuality: quality, updatedAt: new Date() })
    .where(and(eq(people.id, id), eq(people.userId, userId)));
  revalidateApp([`/people/${id}`]);
}

export async function archivePerson(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  await getDb()
    .update(people)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(people.id, id), eq(people.userId, userId)));
  revalidateApp([`/people/${id}`]);
}

export async function restorePerson(id: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(id);
  await getDb()
    .update(people)
    .set({ archivedAt: null, updatedAt: new Date() })
    .where(and(eq(people.id, id), eq(people.userId, userId), isNotNull(people.archivedAt)));
  revalidateApp([`/people/${id}`]);
}

/**
 * Merge `sourceId` into `targetId` (FR-5): move interactions, intro links,
 * reminders; union roles and tags; fill empty target fields; delete source.
 */
export async function mergePeople(targetId: string, sourceId: string): Promise<void> {
  const userId = await requireUserId();
  uuid.parse(targetId);
  uuid.parse(sourceId);
  if (targetId === sourceId) throw new UserError("Cannot merge a person into themselves");
  const db = getDb();

  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(people)
      .where(and(inArray(people.id, [targetId, sourceId]), eq(people.userId, userId)));
    const target = rows.find((r) => r.id === targetId);
    const source = rows.find((r) => r.id === sourceId);
    if (!target || !source) throw new UserError("Person not found");

    await tx.update(interactions).set({ personId: targetId }).where(eq(interactions.personId, sourceId));
    await tx
      .update(interactions)
      .set({ introducedPersonId: targetId })
      .where(eq(interactions.introducedPersonId, sourceId));
    await tx.update(reminders).set({ personId: targetId }).where(eq(reminders.personId, sourceId));
    // Put forward for the same ask as both records, they are one candidate now: the record that got further stands.
    const reached = (s: CandidateState) => ["idea", "no_fit", "asked", "introduced", "helped"].indexOf(s);
    const candidates = await tx.select().from(askCandidates).where(inArray(askCandidates.personId, [targetId, sourceId]));
    for (const c of candidates.filter((x) => x.personId === sourceId)) {
      const own = candidates.find((x) => x.personId === targetId && x.askId === c.askId);
      if (own && reached(c.state) <= reached(own.state)) continue;
      if (own) await tx.delete(askCandidates).where(eq(askCandidates.id, own.id));
      await tx.update(askCandidates).set({ personId: targetId }).where(eq(askCandidates.id, c.id));
    }
    // Deals sent by the person being merged away were sent by the one who stays.
    await tx
      .update(companies)
      .set({ sourcePersonId: targetId })
      .where(and(eq(companies.sourcePersonId, sourceId), eq(companies.userId, userId)));

    const sourceTagIds = (
      await tx.select({ tagId: personTags.tagId }).from(personTags).where(eq(personTags.personId, sourceId))
    ).map((r) => r.tagId);
    if (sourceTagIds.length) {
      await tx
        .insert(personTags)
        .values(sourceTagIds.map((tagId) => ({ personId: targetId, tagId })))
        .onConflictDoNothing();
    }

    const roles = [...new Set([...target.roles, ...source.roles])];
    const fill = <K extends keyof typeof target>(k: K) => target[k] ?? source[k];
    // A stage travels with its clock and its commitment: all three come from the record that supplied it.
    const lp = !target.lpStage && source.lpStage ? source : target;
    const employer = await linkCompany(tx, userId, target.company || source.company, kindForRoles(roles));
    const cadenceDays =
      target.cadenceDays != null && source.cadenceDays != null
        ? Math.min(target.cadenceDays, source.cadenceDays)
        : fill("cadenceDays");
    await tx
      .update(people)
      .set({
        roles,
        preferredName: fill("preferredName"),
        email: fill("email"),
        phone: fill("phone"),
        company: employer?.name ?? null,
        companyId: employer?.id ?? null,
        title: fill("title"),
        location: fill("location"),
        howWeMet: fill("howWeMet"),
        notes: [target.notes, source.notes].filter(Boolean).join("\n\n") || null,
        cadenceDays,
        // Taking the other record's schedule is a change of schedule; keeping their own is not.
        cadenceSetAt: cadenceClock(cadenceDays),
        lpStage: lp.lpStage,
        lpStageSince: lp.lpStageSince,
        lpCommitmentUsd: lp.lpCommitmentUsd,
        dealSourceQuality: fill("dealSourceQuality"),
        updatedAt: new Date(),
      })
      .where(eq(people.id, targetId));

    await tx.delete(people).where(and(eq(people.id, sourceId), eq(people.userId, userId)));
  });

  revalidateApp([`/people/${targetId}`, `/people/${sourceId}`]);
}

/** Count helper used by tests and the people page header. */
export async function countPeople(): Promise<number> {
  const userId = await requireUserId();
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)` })
    .from(people)
    .where(eq(people.userId, userId));
  return Number(row?.n ?? 0);
}
