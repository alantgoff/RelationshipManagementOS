import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentActions, followUps, memoryFacts, pendingActions, people, reminders } from "@/db/schema";
import { dayLabel, suggestDueDate } from "@/domain/due-dates";
import { DEAL_STAGE_LABELS, HEALTH_LABELS, LP_STAGE_LABELS } from "@/domain/enums";
import { encrypt } from "@/lib/crypto";
import { companyEdit, companyKey, respacedOnly } from "@/lib/company-name";
import { addDays, localDate, zonedTimeToUtc } from "@/lib/time";
import { logInteraction, setFollowUpDone } from "@/server/actions/interactions";
import { createPerson, setLpStage, updatePerson } from "@/server/actions/people";
import { completeReminder, createReminder } from "@/server/actions/reminders";
import { companyAtOther, companyKind, dealLeftBehind, listCompanyNames } from "@/server/company-helpers";
import { listPeople } from "@/server/queries/people";
import { getPerson } from "@/server/queries/person";
import { UserError } from "@/server/user-error";
import type { PersonInput } from "@/server/validation";
import { saveCompanyTool, setDealStageTool } from "./company-tools";
import { approveDraft, rejectDraft } from "./drafts";
import { parseToolArguments, type ToolCall } from "./llm";
import { findPeople, getPersonTool, recallTool, whatsDueTool } from "./read-tools";
import {
  capToolText,
  money,
  noonOn,
  personLine,
  requireNotPast,
  resolveId,
  resolvePerson,
  shortId,
  ToolUserError,
  type Args,
  type PersonFields,
  type RaisedKind,
  type ToolContext,
  type ToolOutcome,
} from "./tool-kit";
import { isToolName, TOOL_NAMES, validateToolInput, type ToolName } from "./tool-specs";

export { personDossier } from "./read-tools";
export { personLine, shortId, ToolUserError, type ToolContext, type ToolOutcome, type UndoOp } from "./tool-kit";

/**
 * Tool implementations. Each is a thin wrapper over an owner-scoped v1 action
 * or query, runs inside runAsOwner(), returns compact text with short ids, and
 * records how to undo itself. Errors are written to teach the model what to do
 * next instead of failing the turn.
 */

async function createPersonTool(a: Args<"create_person">, ctx: ToolContext): Promise<ToolOutcome> {
  const [dupe] = await getDb()
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(and(eq(people.userId, ctx.userId), sql`lower(${people.fullName}) = ${a.full_name.trim().toLowerCase()}`, isNull(people.archivedAt)))
    .limit(1);
  if (dupe) {
    throw new ToolUserError(`${dupe.fullName} already exists [${shortId(dupe.id)}]. Use that id; ask the owner if this is a different person with the same name.`);
  }
  const { id } = await createPerson({
    fullName: a.full_name,
    email: a.email,
    company: a.company,
    title: a.title,
    roles: a.roles ?? [],
    tags: a.tags ?? [],
    notes: a.notes,
  });
  const [row] = await listPeople({ q: a.full_name, includeArchived: false }, ctx.now).then((r) => r.filter((p) => p.id === id));
  return {
    ok: true,
    text: `Created: ${row ? personLine(row, ctx.tz) : `${a.full_name} [${shortId(id)}]`}`,
    summary: `Added ${a.full_name}`,
    undo: { kind: "delete_person", id },
  };
}

export function toPersonInput(p: NonNullable<Awaited<ReturnType<typeof getPerson>>>): PersonInput {
  return {
    fullName: p.fullName,
    preferredName: p.preferredName,
    email: p.email,
    phone: p.phone,
    company: p.company,
    title: p.title,
    location: p.location,
    howWeMet: p.howWeMet,
    notes: p.notes,
    roles: p.roles,
    tags: p.tags,
    cadenceDays: p.cadenceDays,
    lpStage: p.lpStage,
    dealSourceQuality: p.dealSourceQuality,
  };
}

/**
 * What a changed company name means for the company the person is linked to:
 * "rename" renames that company for everyone there, "same" is the company they
 * are at, spelled as a text spells it, and anything else links them to the
 * company of the new name. A name the owner has no company for could be a
 * rename or a move, and only they know, so nothing is written until the model
 * has asked.
 */
async function companyChangeFor(a: Args<"update_person">, who: string, linked: string | null): Promise<"rename" | "move" | "same" | undefined> {
  const typed = a.company?.trim();
  if (!typed || !linked) return undefined;
  // The same company in another case (a text is often all lower case) makes no second company: its spelling changes only when asked.
  if (companyKey(typed) === companyKey(linked)) return a.company_change === "rename" ? "rename" : "same";
  const edit = companyEdit(linked, typed, (await listCompanyNames()).map((c) => c.name));
  // Only the spacing changed ("HalcyonAI", "Halcyon AI"): a correction of the company's own name. With the case
  // changed as well ("halcyonai") it is a hurried text, and the name stays as it is, as it does above.
  if (edit.kind === "respell") return a.company_change === "rename" || respacedOnly(typed, linked) ? "rename" : "same";
  if (edit.kind === "existing") {
    if (a.company_change !== "rename") return undefined;
    throw new ToolUserError(
      `Nothing was saved. The owner already has a company called ${edit.name}, so ${linked} cannot take that name. If ${who} now works at ${edit.name}, call update_person again with company_change "move".`,
    );
  }
  if (!a.company_change) {
    throw new ToolUserError(
      `Nothing was saved. ${who} is at ${linked}, and the owner has no company called ${typed}. Ask the owner which they mean: ${linked} is now called ${typed} (a rename, for everyone there), or ${who} moved to ${typed}, a different company. Then call update_person again with company_change "rename" or "move".`,
    );
  }
  return a.company_change;
}

async function updatePersonTool(a: Args<"update_person">, ctx: ToolContext): Promise<ToolOutcome> {
  const id = await resolvePerson(a.person_id, ctx);
  const current = await getPerson(id, ctx.now);
  if (!current) throw new ToolUserError("Person not found.");
  const full = toPersonInput(current);
  const patch: PersonFields = {
    ...(a.company !== undefined ? { company: a.company } : {}),
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.email !== undefined ? { email: a.email } : {}),
    ...(a.location !== undefined ? { location: a.location } : {}),
    ...(a.roles !== undefined ? { roles: a.roles } : {}),
    ...(a.add_tags?.length ? { tags: [...new Set([...(full.tags ?? []), ...a.add_tags])] } : {}),
    ...(a.cadence_days !== undefined ? { cadenceDays: a.cadence_days } : {}),
    ...(a.deal_source_quality !== undefined ? { dealSourceQuality: a.deal_source_quality } : {}),
  };
  if (Object.keys(patch).length === 0) throw new ToolUserError("Nothing to update; pass at least one field.");
  const change = await companyChangeFor(a, current.fullName, current.companyRef?.name ?? null);
  const companyChange = change === "same" ? undefined : change;
  if (change === "same") delete patch.company;
  const fields = Object.keys(patch) as (keyof PersonInput)[];
  if (fields.length === 0) {
    return { ok: true, text: `${current.fullName} is already at ${current.companyRef!.name}; nothing changed.`, summary: `${current.fullName} is already at ${current.companyRef!.name}` };
  }
  // Read before the write: a deal their move would strand, and a company their roles may take from Other.
  const [stranded, atOther] = await Promise.all([dealLeftBehind(id), companyAtOther(id, patch.company)]);
  try {
    await updatePerson(id, { ...full, ...patch, ...(companyChange ? { companyChange } : {}) });
  } catch (err) {
    // A refusal written for the owner (a name another company holds) is one the model can act on.
    if (err instanceof UserError) throw new ToolUserError(`Nothing was saved. ${err.message}`);
    throw err;
  }
  // Record only what changed, read back after validation normalized it.
  const updated = await getPerson(id, ctx.now);
  const afterFull = updated ? toPersonInput(updated) : { ...full, ...patch };
  const before: PersonFields = {};
  const after: PersonFields = {};
  for (const f of fields) {
    (before as Record<string, unknown>)[f] = full[f] ?? null;
    (after as Record<string, unknown>)[f] = afterFull[f] ?? null;
  }
  const renamed = companyChange === "rename" && afterFull.company !== full.company ? `${full.company} to ${afterFull.company}` : null;
  // Undo puts fields back through updatePerson: told "rename", it gives the company its old name back instead of making a second one.
  if (renamed) before.companyChange = "rename";
  const raised = await raisedKind(atOther);
  const moved = updated?.companyRef?.id !== current.companyRef?.id;
  const left = stranded && moved ? ` ${stranded.company}'s deal (${DEAL_STAGE_LABELS[stranded.stage]}) stays there with nobody attached now.` : "";
  const changed = Object.keys(a).filter((k) => k !== "person_id" && k !== "company_change" && !(k === "company" && change === "same"));
  return {
    ok: true,
    text: `Updated ${current.fullName} [${shortId(id)}]: ${changed.join(", ")}.${renamed ? ` Renamed ${renamed} for everyone there.` : ""}${left}`,
    summary: `Updated ${current.fullName} (${changed.join(", ")})${renamed ? `; renamed ${renamed}` : ""}`,
    undo: { kind: "restore_person_fields", id, before, after, ...(raised ? { raised } : {}) },
  };
}

/** What a company that was Other before a write is now, when the write gave it a kind. */
async function raisedKind(companyId: string | null): Promise<RaisedKind | null> {
  const kind = companyId ? await companyKind(companyId) : null;
  return companyId && kind && kind !== "other" ? { companyId, kind } : null;
}

async function logInteractionTool(a: Args<"log_interaction">, ctx: ToolContext): Promise<ToolOutcome> {
  const personId = await resolvePerson(a.person_id, ctx);
  const today = localDate(ctx.now, ctx.tz);
  if (a.occurred_on && a.occurred_on > today) {
    throw new ToolUserError(
      `occurred_on ${a.occurred_on} is after today (${today}), and log_interaction is only for things that already happened. If the owner described a past event with a bare weekday ("met Sam Monday"), use the most recent such day on or before today. If it's still a plan, use set_reminder or add_follow_up instead.`,
    );
  }
  const introducedPersonId = a.introduced_person_id ? await resolvePerson(a.introduced_person_id, ctx) : null;
  for (const f of a.follow_ups ?? []) if (f.due_on) requireNotPast(f.due_on, ctx, "Follow-up due date");
  // A promise given no date gets the one its own words name ("send the memo Friday"); a date that was given always wins (spec 0005 §4).
  // The words are read from the day of the conversation: "Friday" said last week is last week's, and may already have passed.
  const promises = (a.follow_ups ?? []).map((f) => {
    const readOn = f.due_on ? undefined : suggestDueDate(f.description, a.occurred_on ?? today)?.date;
    return { description: f.description, dueOn: f.due_on ?? readOn, readOn };
  });
  const occurredAt = a.occurred_on && a.occurred_on !== today ? noonOn(a.occurred_on, ctx) : ctx.now;
  const { id, sourced, introduced } = await logInteraction({
    personId,
    type: a.type,
    summary: a.summary,
    occurredAt,
    notes: a.notes,
    introducedPersonId,
    followUps: promises.map((f) => ({ description: f.description, dueAt: f.dueOn ? noonOn(f.dueOn, ctx) : null })),
  });
  const p = await getPerson(personId, ctx.now);
  const fus = a.follow_ups?.length ? ` with ${a.follow_ups.length} follow-up${a.follow_ups.length > 1 ? "s" : ""}` : "";
  // Say which dates were read rather than given, so the model can tell the owner and a wrong reading gets corrected.
  const readDates = promises.flatMap((f) => (f.readOn ? [`"${f.description}" on ${dayLabel(f.readOn, a.occurred_on ?? today)}`] : []));
  const dated = readDates.length ? ` Due dates read from your words: ${readDates.join("; ")}.` : "";
  // The audit copy keeps the call as the model made it, so the dates that were read and stored go in the summary, with their year.
  const readOn = promises.flatMap((f) => (f.readOn ? [f.readOn] : []));
  const audited = readOn.length ? ` (due ${readOn.join(", ")}, read from the words)` : "";
  // An intro to a founder is how a deal arrives: say what it did, so the owner hears it (spec 0007 section 2).
  const sent = sourced
    ? ` ${p?.fullName ?? "They"} is now recorded as who sent ${sourced.companyName}${sourced.startedDeal ? `, and ${sourced.companyName} is in the deal flow at New` : ""}.`
    : "";
  // An intro to a company someone was put forward for is that intro made (spec 0008 section 1).
  const asks = introduced?.length ? ` ${introduced.map((i) => `${i.name} now shows as introduced to ${i.company} for "${i.title}"`).join("; ")}.` : "";
  return {
    ok: true,
    text: `Logged ${a.type} with ${p?.fullName ?? "them"} on ${a.occurred_on ?? today}${fus}. Health is now ${p ? HEALTH_LABELS[p.health].toLowerCase() : "updated"}.${dated}${sent}${asks}`,
    summary: `Logged ${a.type} with ${p?.fullName ?? "someone"}: ${a.summary}${fus}${audited}`,
    // An intro that said who sent a deal, or answered an ask, takes that back with it.
    undo: {
      kind: "delete_interaction",
      id,
      ...(sourced ? { sourced: { companyId: sourced.companyId, startedDeal: sourced.startedDeal, personId } } : {}),
      ...(introduced?.length ? { introduced: introduced.map(({ candidateId, from, since }) => ({ candidateId, from, since: since.toISOString() })) } : {}),
    },
  };
}

async function addFollowUpTool(a: Args<"add_follow_up">, ctx: ToolContext): Promise<ToolOutcome> {
  const personId = await resolvePerson(a.person_id, ctx);
  const today = localDate(ctx.now, ctx.tz);
  // The date that was given, else the one the words name ("call back tomorrow"), else a week out.
  const due = a.due_on ?? suggestDueDate(a.description, today)?.date ?? addDays(today, 7);
  requireNotPast(due, ctx, "Due date");
  const { id } = await createReminder({ personId, dueAt: noonOn(due, ctx), reason: a.description });
  return {
    ok: true,
    text: `Follow-up saved [${shortId(id)}] for ${due}: ${a.description}.`,
    summary: `Follow-up for ${due}: ${a.description}`,
    undo: { kind: "delete_reminder", id },
  };
}

async function completeFollowUpTool(a: Args<"complete_follow_up">, ctx: ToolContext): Promise<ToolOutcome> {
  try {
    const id = await resolveId(followUps, a.follow_up_id, ctx.userId, "follow-up");
    const [fu] = await getDb().select().from(followUps).where(eq(followUps.id, id));
    if (fu.completedAt) return { ok: true, text: "That follow-up was already done.", summary: "Follow-up already done" };
    await setFollowUpDone(id, true);
    return { ok: true, text: `Done: ${fu.description}.`, summary: `Completed: ${fu.description}`, undo: { kind: "reopen_follow_up", id } };
  } catch (err) {
    if (!(err instanceof ToolUserError)) throw err;
  }
  const id = await resolveId(reminders, a.follow_up_id, ctx.userId, "follow-up or reminder");
  const [rem] = await getDb().select().from(reminders).where(eq(reminders.id, id));
  if (rem.completedAt) return { ok: true, text: "That reminder was already done.", summary: "Reminder already done" };
  await completeReminder(id);
  return { ok: true, text: `Done: ${rem.reason}.`, summary: `Completed: ${rem.reason}`, undo: { kind: "reopen_reminder", id } };
}

async function setReminderTool(a: Args<"set_reminder">, ctx: ToolContext): Promise<ToolOutcome> {
  const personId = await resolvePerson(a.person_id, ctx);
  requireNotPast(a.due_on, ctx, "Reminder date");
  const { id } = await createReminder({ personId, dueAt: zonedTimeToUtc(a.due_on, 9, 0, ctx.tz), reason: a.reason });
  return {
    ok: true,
    text: `Reminder set [${shortId(id)}] for ${a.due_on}: ${a.reason}.`,
    summary: `Reminder for ${a.due_on}: ${a.reason}`,
    undo: { kind: "delete_reminder", id },
  };
}

async function lpState(id: string) {
  const [row] = await getDb()
    .select({ fullName: people.fullName, stage: people.lpStage, roles: people.roles, commitment: people.lpCommitmentUsd })
    .from(people)
    .where(eq(people.id, id));
  return row;
}

async function setLpStageTool(a: Args<"set_lp_stage">, ctx: ToolContext): Promise<ToolOutcome> {
  const id = await resolvePerson(a.person_id, ctx);
  const before = await lpState(id);
  const atOther = await companyAtOther(id);
  await setLpStage(id, a.stage, a.commitment_usd);
  const after = await lpState(id);
  const raised = await raisedKind(atOther);
  const amount = a.commitment_usd ? ` at ${money(a.commitment_usd)}` : "";
  return {
    ok: true,
    text: `${before.fullName} is now at LP stage ${LP_STAGE_LABELS[a.stage]}${amount}.`,
    summary: `${before.fullName}: LP stage ${before.stage ? LP_STAGE_LABELS[before.stage] : "none"} → ${LP_STAGE_LABELS[a.stage]}${amount}`,
    undo: {
      kind: "restore_lp",
      id,
      stage: before.stage,
      rolesAdded: after.roles.filter((r) => !before.roles.includes(r)),
      rolesRemoved: before.roles.filter((r) => !after.roles.includes(r)),
      ...(raised ? { raised } : {}),
      commitmentUsd: before.commitment,
      after: { stage: after.stage, commitmentUsd: after.commitment },
    },
  };
}

async function rememberTool(a: Args<"remember">, ctx: ToolContext): Promise<ToolOutcome> {
  const personId = a.person_id ? await resolvePerson(a.person_id, ctx) : null;
  const [row] = await getDb()
    .insert(memoryFacts)
    .values({ userId: ctx.userId, personId, fact: a.fact.trim(), sourceKind: ctx.sourceKind ?? "message", sourceId: ctx.sourceMessageId, validFrom: ctx.now })
    .returning({ id: memoryFacts.id });
  const who = personId ? (await getPerson(personId, ctx.now))?.fullName : "you";
  return {
    ok: true,
    text: `Remembered about ${who}: ${a.fact}`,
    summary: `Remembered about ${who}: ${a.fact}`,
    undo: { kind: "invalidate_fact", id: row.id },
  };
}

async function draftMessageTool(a: Args<"draft_message">, ctx: ToolContext): Promise<ToolOutcome> {
  const personId = await resolvePerson(a.person_id, ctx);
  const p = await getPerson(personId, ctx.now);
  if (!p) throw new ToolUserError("Person not found.");
  const [row] = await getDb()
    .insert(pendingActions)
    .values({ userId: ctx.userId, kind: "message_draft", personId, channel: a.channel, bodyEnc: encrypt(a.body.trim()), turnId: ctx.turnId })
    .returning({ id: pendingActions.id });
  const emailNote = a.channel === "email" && !p.email ? " There is no email address on file for them." : "";
  return {
    ok: true,
    text: `Draft saved [${shortId(row.id)}] for ${p.fullName} (${a.channel}). It is shown to the owner verbatim right after your reply, so don't repeat it; just say what it does and ask them to reply 👍 once they've sent it.${emailNote}`,
    // The summary is plaintext like the audit input: a long intent may hold the message's substance.
    summary: `Drafted a ${a.channel} message to ${p.fullName}${a.intent.length <= AUDIT_TEXT_MAX ? `: ${a.intent}` : ""}`,
    undo: { kind: "discard_draft", id: row.id },
    draftId: row.id,
  };
}

async function resolveDraftTool(a: Args<"resolve_draft">, ctx: ToolContext): Promise<ToolOutcome> {
  const id = await resolveId(pendingActions, a.draft_id, ctx.userId, "draft");
  const done = a.action === "sent" ? await approveDraft(ctx.userId, id, ctx.now) : await rejectDraft(ctx.userId, id, ctx.now);
  if (!done) throw new ToolUserError("That draft is no longer waiting (already logged or discarded).");
  return {
    ok: true,
    text: a.action === "sent" ? `Logged as sent to ${done.name}.` : `Discarded the draft to ${done.name}.`,
    summary: done.summary,
    undo: done.undo,
  };
}

const IMPLEMENTATIONS: { [N in ToolName]: (a: Args<N>, ctx: ToolContext) => Promise<ToolOutcome> } = {
  find_people: findPeople,
  get_person: getPersonTool,
  create_person: createPersonTool,
  update_person: updatePersonTool,
  log_interaction: logInteractionTool,
  add_follow_up: addFollowUpTool,
  complete_follow_up: completeFollowUpTool,
  set_reminder: setReminderTool,
  set_lp_stage: setLpStageTool,
  save_company: saveCompanyTool,
  set_deal_stage: setDealStageTool,
  whats_due: whatsDueTool,
  remember: rememberTool,
  recall: recallTool,
  draft_message: draftMessageTool,
  resolve_draft: resolveDraftTool,
};

/** Read-only tools are not recorded as undoable actions but still appear in `why`. */
export const READ_ONLY_TOOLS: ReadonlySet<ToolName> = new Set(["find_people", "get_person", "whats_due", "recall"]);

/** Longest free text (a draft's intent) kept in plaintext audit rows: the input and the summary. */
const AUDIT_TEXT_MAX = 80;

/** An id, enum or number: safe to keep in the audit copy of any call. */
const isSafeScalar = (v: unknown) =>
  v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 40 && !/\s/.test(v));

/**
 * The audit copy of a call's arguments (plaintext jsonb). Message text stays
 * only in encrypted storage. Valid calls of other tools keep the arguments as
 * validated (the same data the CRM stores; keys the tool doesn't take, where
 * the model may have put anything, are dropped). A draft_message, valid or not,
 * never keeps its body, nested values or long text; a call that failed
 * validation or named an unknown tool (where a message may sit under any key)
 * keeps only ids, enums and numbers.
 */
function auditInput(name: string, args: Record<string, unknown> | null, validated: Record<string, unknown> | null): Record<string, unknown> {
  if (!args) return {};
  if (validated && name !== "draft_message") return validated;
  const valid = validated !== null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const keep = valid ? key !== "body" && (isSafeScalar(value) || (typeof value === "string" && value.length <= AUDIT_TEXT_MAX)) : isSafeScalar(value);
    if (keep) out[key] = value;
    else out[key] = typeof value === "string" ? `[${value.length} characters, not stored]` : "[not stored]";
  }
  return out;
}

/** Validate and run one tool call, record it, and return text for the model. Never throws. */
export async function executeToolCall(call: ToolCall, ctx: ToolContext): Promise<ToolOutcome> {
  const name = call.function.name;
  const args = parseToolArguments(call);
  let validated: Record<string, unknown> | null = null;
  let outcome: ToolOutcome;
  if (!isToolName(name)) {
    outcome = { ok: false, text: `Unknown tool "${name}". Available tools: ${TOOL_NAMES.join(", ")}.`, summary: `Unknown tool ${name}` };
  } else if (!args) {
    outcome = { ok: false, text: "The arguments were not valid JSON. Call the tool again with a JSON object.", summary: `${name}: invalid JSON` };
  } else {
    const parsed = validateToolInput(name, args);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
      outcome = { ok: false, text: `Invalid arguments for ${name}: ${issues}. Fix them and call again.`, summary: `${name}: invalid arguments` };
    } else {
      validated = parsed.data as Record<string, unknown>;
      try {
        const impl = IMPLEMENTATIONS[name] as (a: unknown, c: ToolContext) => Promise<ToolOutcome>;
        outcome = await impl(parsed.data, ctx);
      } catch (err) {
        if (err instanceof ToolUserError) {
          outcome = { ok: false, text: err.message, summary: `${name}: ${err.message}` };
        } else {
          console.error(`[agent] tool ${name} failed`, err);
          outcome = {
            ok: false,
            text: `${name} failed because of an internal error and nothing was saved by this call. Tell the owner it didn't save.`,
            summary: `${name}: internal error`,
          };
        }
      }
    }
  }
  outcome = { ...outcome, text: capToolText(outcome.text) };
  await getDb()
    .insert(agentActions)
    .values({
      userId: ctx.userId,
      turnId: ctx.turnId,
      tool: name,
      input: auditInput(name, args, validated),
      ok: outcome.ok,
      summary: outcome.summary.slice(0, 500),
      undo: (outcome.undo as unknown as Record<string, unknown>) ?? null,
    });
  return outcome;
}
