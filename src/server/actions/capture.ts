"use server";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { executePlan } from "@/agent/capture-plan";
import { answerQuestion } from "@/agent/plain";
import { undoTurn, WEB_PROVIDER } from "@/agent/undo";
import { getDb } from "@/db/client";
import { agentTurns } from "@/db/schema";
import { MAX_CAPTURE_CHARS, parseCapture } from "@/domain/language/capture";
import { describePlan } from "@/domain/language/describe";
import { readQuestion } from "@/domain/language/questions";
import type { CapturePlan, ConfirmedPlan, PreviewLine } from "@/domain/language/types";
import { encryptionReady } from "@/lib/crypto";
import { onOwnComputer, requireUserId } from "@/server/auth";
import { captureIndex } from "@/server/queries/capture";
import { getProgress } from "@/server/queries/progress";
import { UserError } from "@/server/user-error";
import { confirmedPlanInput, uuid } from "@/server/validation";

/** The "What happened?" box (spec 0006 section 3): read, confirm, undo. */

export type Preview = ({ kind: "answer"; lines: string[] } | { kind: "plan"; plan: CapturePlan; lines: PreviewLine[] }) & {
  /** The box could make nothing of it, and there is an assistant to ask instead (spec 0010). */
  askAssistant?: boolean;
};

/** An assistant this owner can talk to in the app: unlocked or connected, or theirs to connect because this is their own computer. */
const assistantToAsk = async (): Promise<boolean> => encryptionReady() && (onOwnComputer() || (await getProgress()).assistant);

const captureText = z.string().trim().min(1, "Write what happened first").max(MAX_CAPTURE_CHARS, "That's too long to read in one go. Try a sentence or two.");
/** The owner's answers about companies: a name as written, to that company's id or "new". */
const companyAnswers = z.record(z.string().max(200), z.union([z.uuid(), z.literal("new")])).default({});

export async function previewCapture(raw: string, subjectId?: string, answers?: Record<string, string>): Promise<Preview> {
  const userId = await requireUserId();
  const text = captureText.parse(raw);
  if (subjectId !== undefined) uuid.parse(subjectId);
  const now = new Date();
  const { tz, ...index } = await captureIndex(now);
  const question = readQuestion(text, index.people);
  if (question) {
    const about = question.kind === "unknown" && subjectId && index.people.some((p) => p.id === subjectId) ? ({ kind: "person", personId: subjectId } as const) : question;
    // The turn id is for tools that write; these only read.
    const answer = await answerQuestion(about, { userId, turnId: "", sourceMessageId: null, sourceKind: "web", now, tz });
    if (answer === null) return { kind: "answer", lines: ["I can't answer that one here. Try 'who needs me?' or ask about one person by name."], askAssistant: await assistantToAsk() };
    return { kind: "answer", lines: answer.split("\n") };
  }
  const plan = parseCapture(text, { ...index, subjectId, companyChoices: companyAnswers.parse(answers ?? {}) });
  return { kind: "plan", plan, lines: describePlan(plan, index.today, text), askAssistant: plan.items.length === 0 && (await assistantToAsk()) };
}

export interface Committed {
  turnId: string;
  saved: number;
  total: number;
  failed?: string;
}

export async function commitCapture(raw: ConfirmedPlan): Promise<Committed> {
  const userId = await requireUserId();
  const plan = confirmedPlanInput.parse(raw);
  const now = new Date();
  const { tz } = await captureIndex(now);
  const { turnId, done, total, failed } = await executePlan(plan, { userId, source: "web", now, tz });
  return { turnId, saved: done.length, total, ...(failed ? { failed } : {}) };
}

/** Reverses exactly the capture it is given, and only one typed on the web by this owner. */
export async function undoCapture(turnId: string): Promise<{ notes: string[] }> {
  const userId = await requireUserId();
  uuid.parse(turnId);
  const [turn] = await getDb()
    .select({ id: agentTurns.id })
    .from(agentTurns)
    .where(and(eq(agentTurns.id, turnId), eq(agentTurns.userId, userId), eq(agentTurns.provider, WEB_PROVIDER)));
  if (!turn) throw new UserError("There's nothing to undo.");
  const { failed, notes } = await undoTurn(userId, turnId);
  if (failed.length) throw new UserError(`Couldn't undo: ${failed.join("; ")}. Try again.`);
  return { notes };
}
