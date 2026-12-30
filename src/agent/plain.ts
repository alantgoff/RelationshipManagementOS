import { parseCapture } from "@/domain/language/capture";
import { describePlan, nameOf } from "@/domain/language/describe";
import { readQuestion } from "@/domain/language/questions";
import { resolvePlan } from "@/domain/language/resolve";
import type { CapturePlan, Question } from "@/domain/language/types";
import { captureIndex } from "@/server/queries/capture";
import { executePlan, withoutIds } from "./capture-plan";
import { personDossier, whatsDueTool } from "./read-tools";
import type { ToolContext } from "./tool-kit";

/**
 * The assistant with no model (spec 0006 section 4): it saves a sentence it can
 * read for certain, answers two questions from the records, and otherwise says
 * plainly that nothing was saved. It keeps no state between messages.
 */

/** Longer than this is a message for the model, not a sentence. */
const MAX_PLAIN_CHARS = 1_500;
const UNKNOWN_QUESTION = "and that's not a question I can answer by rule. Try 'who needs me?' or ask about one person by name. Nothing was saved.";
const UNREAD = "and I couldn't read that reliably by rule, so nothing was saved. Try: 'call with Dana today, send her the memo Friday'.";

/** The assistant's own answer to a question it can read, without ids; null when it cannot. */
export async function answerQuestion(q: Question, ctx: ToolContext): Promise<string | null> {
  if (q.kind === "unknown") return null;
  return withoutIds(q.kind === "this_week" ? (await whatsDueTool({}, ctx)).text : await personDossier(q.personId, ctx));
}

/** Why a plan was not saved, by the first thing in its way: the model's absence only when nothing else is. */
function blocker(plan: CapturePlan, noModel: string): string {
  const which = plan.people.find((p) => p.status === "ambiguous");
  if (which) {
    const names = which.candidates.map((c) => c.label).join(" and ");
    if (which.key.startsWith("q:")) return `I'm not sure who '${which.mention}' is: ${names}. Say it again with the name. Nothing was saved.`;
    if (which.key.startsWith("at:")) return `Who did you mean ${which.mention.replace(/^someone /, "")}: ${names}? Say it again with the name. Nothing was saved.`;
    const count = ["", "", "two", "three", "four"][which.candidates.length] ?? "several";
    return `I know ${count} people called ${which.mention}: ${names}. Say it again with the last name. Nothing was saved.`;
  }
  const company = plan.companies.find((c) => c.status === "maybe");
  if (company) return `I have ${company.candidate!.label} but not ${company.label}. Say it again with the company's full name. Nothing was saved.`;
  const vague = plan.people.find((p) => p.status !== "known" && (p.status === "maybe" || !p.newPerson?.fullName.includes(" ")));
  if (vague) return `I don't know who ${nameOf(vague)} is. Say it again with their full name. Nothing was saved.`;
  const alone = plan.warnings.find((w) => w.code === "left_alone");
  if (alone) return `${alone.text} Nothing was saved.`;
  const why = plan.leftover.find((l) => l.why)?.why;
  return why ? `${why} Say it again with the name. Nothing was saved.` : `${noModel}, ${UNREAD}`;
}

/** `noModel` says why the model isn't answering. Null when this is not something to answer by rule: the caller's own apology stands. */
export async function answerWithoutModel(text: string, ctx: ToolContext, noModel: string): Promise<{ reply: string; saved: boolean } | null> {
  if (!text.trim() || text.length > MAX_PLAIN_CHARS || /<attachment\b/i.test(text)) return null;
  const index = await captureIndex(ctx.now);
  const question = readQuestion(text, index.people);
  if (question) return { reply: (await answerQuestion(question, ctx)) ?? `${noModel}, ${UNKNOWN_QUESTION}`, saved: false };

  const plan = parseCapture(text, index);
  const confirmed = plan.confident ? resolvePlan(plan) : null;
  if (!confirmed || "missing" in confirmed) return { reply: blocker(plan, noModel), saved: false };
  const { done, total, failed } = await executePlan(confirmed, { userId: ctx.userId, source: "message", turnId: ctx.turnId, sourceMessageId: ctx.sourceMessageId, now: ctx.now, tz: ctx.tz });
  if (failed) {
    return done.length
      ? { reply: `Saved ${done.length} of ${total}: ${done.map((d) => d.summary).join("; ")}. Then: ${failed} Say undo to take back what was saved.`, saved: true }
      : { reply: `${failed} Nothing was saved.`, saved: false };
  }
  const lines = describePlan(plan, index.today).map((l) => l.text.replace(/\.$/, ""));
  return { reply: `Saved: ${lines.join("; ")}. Say undo if I got it wrong.`, saved: true };
}
