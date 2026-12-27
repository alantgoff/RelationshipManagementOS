import { and, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentActions, agentTurns, askCandidates, asks, channelMessages, companies, interactions, memoryFacts, pendingActions, people, reminders } from "@/db/schema";
import { CANDIDATE_STATE_LABELS } from "@/domain/enums";
import { clearDeal, setDealSource } from "@/server/actions/companies";
import { deleteInteraction, setFollowUpDone } from "@/server/actions/interactions";
import { archivePerson, updatePerson } from "@/server/actions/people";
import { deleteReminder } from "@/server/actions/reminders";
import { backToOther, forgetDeal } from "@/server/company-helpers";
import { getPerson } from "@/server/queries/person";
import { revalidateApp } from "@/server/revalidate";
import type { PersonInput } from "@/server/validation";
import { undoCompany } from "./company-undo";
import type { UndoOp } from "./tool-kit";
import { toPersonInput } from "./tools";

/**
 * `undo` reverses the changes of the most recent turn that changed something,
 * newest first, within UNDO_WINDOW_MS. It never clobbers later edits: profile
 * fields are restored only where they still hold what the agent wrote, and a
 * person the agent created is archived rather than deleted once they have
 * history. `why` lists what the most recent turn read and did.
 */

export const UNDO_WINDOW_MS = 24 * 60 * 60_000;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const notFound = (err: unknown) => err instanceof Error && /not found/i.test(err.message);

/**
 * Take back what logging an intro gave a company (spec 0007 section 2): who
 * sent it, and the deal at New it started. Each only while it is still as the
 * intro left it, so a source the owner has since picked, or a deal they have
 * moved on, stays.
 */
async function unsource(s: NonNullable<Extract<UndoOp, { kind: "delete_interaction" }>["sourced"]>, userId: string): Promise<string | null> {
  const [company] = await getDb()
    .select({ name: companies.name, sourcePersonId: companies.sourcePersonId, dealStage: companies.dealStage, since: companies.dealStageSince })
    .from(companies)
    .where(and(eq(companies.id, s.companyId), eq(companies.userId, userId)));
  if (!company) return null;
  if (company.sourcePersonId !== s.personId) return `left who sent you ${company.name} alone because it changed since`;
  // The deal first: should the second write fail, a retry still finds the source and finishes the job.
  if (s.startedDeal && company.dealStage === "new") {
    await clearDeal(s.companyId);
    if (company.since) await forgetDeal(getDb(), userId, s.companyId, company.since);
  }
  await setDealSource(s.companyId, null);
  const moved = s.startedDeal && company.dealStage !== null && company.dealStage !== "new";
  return moved ? `left ${company.name} in your deal flow because the deal has moved since` : null;
}

/**
 * Someone an undone intro had moved, who has moved on since: their state is the
 * owner's own word and stays, and so does the intro in Help given. Said, so it
 * is not a surprise there. Empty when no intro is counted for them any more.
 */
async function stillIntroduced(candidateId: string, userId: string): Promise<string[]> {
  const [c] = await getDb()
    .select({ name: people.fullName, state: askCandidates.state, title: asks.title, company: companies.name })
    .from(askCandidates)
    .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId)))
    .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
    .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId)))
    .where(and(eq(askCandidates.id, candidateId), eq(askCandidates.userId, userId), isNotNull(askCandidates.introducedAt)));
  return c ? [`left ${c.name} at ${CANDIDATE_STATE_LABELS[c.state]} on "${c.title}" because that changed since, so the intro to ${c.company} still counts`] : [];
}

/** Apply one undo op. Returns a note when part of it was skipped. */
async function applyUndo(op: UndoOp, userId: string): Promise<string | null> {
  const db = getDb();
  switch (op.kind) {
    case "delete_interaction":
      await deleteInteraction(op.id).catch((err) => {
        if (!notFound(err)) throw err;
      });
      // Whoever it showed as introduced goes back to where they were, unless they have moved on since.
      const stayed: string[] = [];
      for (const i of op.introduced ?? []) {
        const back = await db
          .update(askCandidates)
          .set({ state: i.from, stateSince: new Date(i.since), introducedAt: null, updatedAt: new Date() })
          .where(and(eq(askCandidates.id, i.candidateId), eq(askCandidates.userId, userId), eq(askCandidates.state, "introduced")))
          .returning({ id: askCandidates.id });
        if (back.length === 0) stayed.push(...(await stillIntroduced(i.candidateId, userId)));
      }
      if (op.introduced?.length) revalidateApp(["/portfolio"]);
      return [...stayed, ...(op.sourced ? [await unsource(op.sourced, userId)] : [])].filter(Boolean).join("; ") || null;
    case "delete_person": {
      const owned = and(eq(people.id, op.id), eq(people.userId, userId));
      // History is anything that would be lost with them: interactions (including intros
      // naming them), reminders, live facts and live drafts. Facts and drafts this same
      // turn added were already reverted by the newer steps, so they don't count.
      const [[i], [r], [f], [d]] = await Promise.all([
        db
          .select({ n: count() })
          .from(interactions)
          .where(and(eq(interactions.userId, userId), or(eq(interactions.personId, op.id), eq(interactions.introducedPersonId, op.id)))),
        db.select({ n: count() }).from(reminders).where(and(eq(reminders.personId, op.id), eq(reminders.userId, userId))),
        db.select({ n: count() }).from(memoryFacts).where(and(eq(memoryFacts.personId, op.id), eq(memoryFacts.userId, userId), isNull(memoryFacts.validTo))),
        db
          .select({ n: count() })
          .from(pendingActions)
          .where(and(eq(pendingActions.personId, op.id), eq(pendingActions.userId, userId), inArray(pendingActions.status, ["pending", "approved"]))),
      ]);
      if (Number(i.n) + Number(r.n) + Number(f.n) + Number(d.n) > 0) {
        await archivePerson(op.id);
        return "archived them instead of deleting, since they have history now";
      }
      await db.delete(people).where(owned);
      revalidateApp();
      return null;
    }
    case "delete_reminder":
      await deleteReminder(op.id).catch((err) => {
        if (!notFound(err)) throw err;
      });
      return null;
    case "reopen_follow_up":
      await setFollowUpDone(op.id, false);
      return null;
    case "reopen_reminder":
      await db.update(reminders).set({ completedAt: null }).where(and(eq(reminders.id, op.id), eq(reminders.userId, userId)));
      revalidateApp();
      return null;
    case "restore_person":
      await updatePerson(op.id, op.input);
      return null;
    case "restore_person_fields": {
      const current = await getPerson(op.id);
      if (!current) return "they no longer exist";
      const now = toPersonInput(current);
      const restore: Partial<PersonInput> = {};
      const skipped: string[] = [];
      for (const [field, value] of Object.entries(op.before) as [keyof PersonInput, unknown][]) {
        if (same(now[field], op.after[field])) (restore as Record<string, unknown>)[field] = value;
        else skipped.push(field);
      }
      if (Object.keys(restore).length) await updatePerson(op.id, { ...now, ...restore });
      if (op.raised && !skipped.includes("roles")) await backToOther(op.raised.companyId, op.raised.kind);
      return skipped.length ? `left ${skipped.join(", ")} alone because it changed since` : null;
    }
    case "restore_lp": {
      const [row] = await db
        .select({ stage: people.lpStage, commitment: people.lpCommitmentUsd, roles: people.roles })
        .from(people)
        .where(and(eq(people.id, op.id), eq(people.userId, userId)));
      if (!row) return "they no longer exist";
      if (op.after && (row.stage !== op.after.stage || row.commitment !== op.after.commitmentUsd)) {
        return "left the LP stage alone because it changed since";
      }
      // Take off only the roles the tool added and put back only those it took off; roles added since stay.
      const kept = op.rolesAdded ? row.roles.filter((role) => !op.rolesAdded!.includes(role)) : (op.roles ?? row.roles);
      const roles = [...new Set([...kept, ...(op.rolesRemoved ?? [])])];
      await db
        .update(people)
        .set({
          lpStage: op.stage,
          roles,
          lpCommitmentUsd: op.commitmentUsd,
          // The stage clock restarts only when the stage itself is put back, not for a commitment alone.
          ...(op.stage !== row.stage ? { lpStageSince: op.stage ? new Date() : null } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(people.id, op.id), eq(people.userId, userId)));
      if (op.raised) await backToOther(op.raised.companyId, op.raised.kind);
      revalidateApp([`/people/${op.id}`]);
      return null;
    }
    case "delete_company":
    case "restore_company":
    case "restore_deal":
      return undoCompany(op, userId);
    case "invalidate_fact":
      await db.update(memoryFacts).set({ validTo: new Date() }).where(and(eq(memoryFacts.id, op.id), eq(memoryFacts.userId, userId)));
      return null;
    case "discard_draft":
      await db
        .update(pendingActions)
        .set({ status: "rejected", resolvedAt: new Date() })
        .where(and(eq(pendingActions.id, op.id), eq(pendingActions.userId, userId), eq(pendingActions.status, "pending")));
      return null;
    case "unapprove_draft":
      await deleteInteraction(op.interactionId).catch((err) => {
        if (!notFound(err)) throw err;
      });
      await db
        .update(pendingActions)
        .set({ status: "pending", resolvedAt: null })
        .where(and(eq(pendingActions.id, op.id), eq(pendingActions.userId, userId), eq(pendingActions.status, "approved")));
      return null;
    case "restore_draft":
      await db
        .update(pendingActions)
        .set({ status: "pending", resolvedAt: null })
        .where(and(eq(pendingActions.id, op.id), eq(pendingActions.userId, userId), eq(pendingActions.status, "rejected")));
      return null;
  }
}

/** A turn that is a sentence typed on the web (spec 0006): its own Undo link reverses it, a texted `undo` never does. */
export const WEB_PROVIDER = "web";
const texted = or(isNull(agentTurns.provider), ne(agentTurns.provider, WEB_PROVIDER));

const stillDone = (userId: string) => and(eq(agentActions.userId, userId), eq(agentActions.ok, true), isNull(agentActions.undoneAt), isNotNull(agentActions.undo));

/** Reverse the latest turn's changes. Returns a reply for the owner. */
export async function undoLastTurn(userId: string, now = new Date()): Promise<string> {
  const db = getDb();
  const [latest] = await db
    .select({ turnId: agentActions.turnId, createdAt: agentActions.createdAt })
    .from(agentActions)
    .innerJoin(agentTurns, eq(agentTurns.id, agentActions.turnId))
    .where(and(stillDone(userId), texted))
    .orderBy(desc(agentActions.createdAt))
    .limit(1);
  if (!latest) return "There's nothing to undo.";
  if (latest.createdAt.getTime() < now.getTime() - UNDO_WINDOW_MS) {
    return "My last change was more than a day ago, so I won't undo it by text. You can edit it in the app.";
  }
  const { reverted, notes, failed } = await undoTurn(userId, latest.turnId, now);
  const lines: string[] = [];
  if (reverted.length) lines.push(`Undid: ${reverted.join("; ")}.`);
  if (notes.length) lines.push(`Note: ${notes.join("; ")}.`);
  if (failed.length) lines.push(`Couldn't undo: ${failed.join("; ")}. Text "undo" again to retry.`);
  return lines.join(" ");
}

export interface UndoneTurn {
  /** What was put back, newest first, in the audit's words. */
  reverted: string[];
  notes: string[];
  failed: string[];
}

/** Reverse one turn's changes, newest first. Steps already undone, or older than the window, are left out. */
export async function undoTurn(userId: string, turnId: string, now = new Date()): Promise<UndoneTurn> {
  const db = getDb();
  const undoable = await db
    .select()
    .from(agentActions)
    .where(and(stillDone(userId), eq(agentActions.turnId, turnId), gte(agentActions.createdAt, new Date(now.getTime() - UNDO_WINDOW_MS))))
    .orderBy(desc(agentActions.createdAt));

  const reverted: string[] = [];
  const revertedIds: string[] = [];
  const notes: string[] = [];
  const failed: string[] = [];
  for (const a of undoable) {
    try {
      const note = await applyUndo(a.undo as unknown as UndoOp, userId);
      reverted.push(a.summary);
      revertedIds.push(a.id);
      if (note) notes.push(`${a.summary}: ${note}`);
    } catch (err) {
      console.error("[agent] undo failed", a.id, err);
      failed.push(a.summary);
    }
  }
  // Only what was actually reverted is marked; a failed step stays undoable and is retried next time.
  if (revertedIds.length) await db.update(agentActions).set({ undoneAt: now }).where(inArray(agentActions.id, revertedIds));
  return { reverted, notes, failed };
}

/** Explain the most recent turn: the tools it used and what each returned. */
export async function explainLastTurn(userId: string): Promise<string> {
  const db = getDb();
  const [[turn], [lastOut]] = await Promise.all([
    db.select({ id: agentTurns.id, createdAt: agentTurns.createdAt }).from(agentTurns).where(and(eq(agentTurns.userId, userId), texted)).orderBy(desc(agentTurns.createdAt)).limit(1),
    db
      .select({ kind: channelMessages.kind })
      .from(channelMessages)
      .where(and(eq(channelMessages.userId, userId), eq(channelMessages.direction, "out"), isNull(channelMessages.error)))
      .orderBy(desc(channelMessages.createdAt), desc(channelMessages.id))
      .limit(1),
  ]);
  // A brief writes no turn; don't pass off an older turn as the basis for it. It's "your
  // brief" only while the brief is the latest message that reached the owner (this reply
  // isn't sent yet): any reply since, a command's or a turn's, means it isn't.
  if (lastOut?.kind === "brief") {
    return "My last message was your brief: it comes straight from your records (follow-ups and reminders due, and who's going cold) and didn't change anything.";
  }
  if (!turn) return "I haven't answered anything yet.";
  const actions = await db
    .select({ tool: agentActions.tool, summary: agentActions.summary, ok: agentActions.ok, undoneAt: agentActions.undoneAt })
    .from(agentActions)
    .where(eq(agentActions.turnId, turn.id))
    .orderBy(agentActions.createdAt);
  if (actions.length === 0) return "My last reply didn't read or change any of your records; it came from our conversation and the context I keep.";
  const lines = actions.map((a) => `- ${a.summary}${a.ok ? "" : " (failed)"}${a.undoneAt ? " (undone)" : ""}`);
  return `My last answer was based on:\n${lines.join("\n")}`;
}
