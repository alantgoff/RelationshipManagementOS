import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { pendingActions, people } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { logInteraction } from "@/server/actions/interactions";
import { openingLine } from "./text";
import type { ToolOutcome } from "./tool-kit";

/**
 * Resolving a pending draft, shared by the code commands (👍, "skip",
 * tapbacks) and the resolve_draft tool. Callers run as the owner and record
 * the returned undo op in agent_actions.
 */

/** `text` says it to whoever asked: the owner, or the model. */
export type ResolvedDraft = Required<Pick<ToolOutcome, "text" | "summary" | "undo">>;

/**
 * Move a pending draft to `status`; null if it isn't pending. The write checks
 * that again, so two approvals can't both log an interaction.
 */
async function claimPending(userId: string, draftId: string, status: "approved" | "rejected", now: Date) {
  const pending = and(
    eq(pendingActions.id, draftId),
    eq(pendingActions.userId, userId),
    eq(pendingActions.status, "pending"),
  );
  const [draft] = await getDb()
    .select({
      personId: pendingActions.personId,
      channel: pendingActions.channel,
      bodyEnc: pendingActions.bodyEnc,
      name: people.fullName,
    })
    .from(pendingActions)
    .innerJoin(people, eq(people.id, pendingActions.personId))
    .where(pending);
  if (!draft) return null;
  const claimed = await getDb()
    .update(pendingActions)
    .set({ status, resolvedAt: now })
    .where(pending)
    .returning({ id: pendingActions.id });
  return claimed.length ? draft : null;
}

/** Mark a draft as sent by the owner and log it as an interaction. Null if it isn't pending. */
export async function approveDraft(userId: string, draftId: string, now: Date): Promise<ResolvedDraft | null> {
  const draft = await claimPending(userId, draftId, "approved", now);
  if (!draft) return null;
  const body = decrypt(draft.bodyEnc);
  const { id } = await logInteraction({
    personId: draft.personId,
    type: draft.channel === "email" ? "email" : "message",
    summary: `Sent: ${openingLine(body, 120)}`,
    notes: body,
    occurredAt: now,
  });
  return {
    text: `Logged as sent to ${draft.name}.`,
    summary: `Logged the ${draft.channel} you sent to ${draft.name}`,
    undo: { kind: "unapprove_draft", id: draftId, interactionId: id },
  };
}

/** Discard a pending draft. Null if it isn't pending. */
export async function rejectDraft(userId: string, draftId: string, now: Date): Promise<ResolvedDraft | null> {
  const draft = await claimPending(userId, draftId, "rejected", now);
  if (!draft) return null;
  return {
    text: `Discarded the draft to ${draft.name}.`,
    summary: `Discarded the ${draft.channel} draft to ${draft.name}`,
    undo: { kind: "restore_draft", id: draftId },
  };
}
