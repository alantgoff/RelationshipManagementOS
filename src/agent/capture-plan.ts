import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentTurns } from "@/db/schema";
import type { ConfirmedPlan } from "@/domain/language/types";
import { localDate } from "@/lib/time";
import type { ToolContext, ToolOutcome } from "./tool-kit";
import type { ToolName } from "./tool-specs";
import { executeToolCall } from "./tools";
import { WEB_PROVIDER } from "./undo";

/**
 * Saves a confirmed plan through the assistant's own tools (spec 0006 section
 * 2), so validation, owner scoping, the audit trail and undo are the ones that
 * already exist. The owner's text is not read again here.
 */

export interface PlannedCall {
  tool: ToolName;
  /** An argument left undefined was not said, and is dropped when the call is written as JSON. */
  args: Record<string, unknown>;
  /** The ref key of the person this call creates; later calls name them as "$key". */
  creates?: string;
}

/** In touch every month, as the level-1 form starts someone new. */
const NEW_PERSON_CADENCE = 30;

export function compilePlan(plan: ConfirmedPlan, today: string): PlannedCall[] {
  const who = (key: string) => plan.people.find((p) => p.key === key)?.personId ?? `$${key}`;
  const nameOf = (key: string) => plan.people.find((p) => p.key === key)?.label ?? "them";
  const company = (key: string) => plan.companies.find((c) => c.key === key)?.label ?? key;
  const companies: PlannedCall[] = [];
  const people: PlannedCall[] = [];
  const talks: PlannedCall[] = [];
  const deals: PlannedCall[] = [];
  const rest: PlannedCall[] = [];

  for (const p of plan.people) {
    if (!p.create) continue;
    const { fullName, company: at, title, roles } = p.create;
    people.push({ tool: "create_person", args: { full_name: fullName, company: at, title, roles: roles?.length ? roles : undefined }, creates: p.key });
    if (!roles?.length) people.push({ tool: "update_person", args: { person_id: `$${p.key}`, cadence_days: NEW_PERSON_CADENCE } });
  }
  for (const i of plan.items) {
    switch (i.kind) {
      case "company":
        companies.push({
          tool: "save_company",
          args: { company: company(i.company), kind: i.set.kind, round: i.set.round, sector: i.set.sector, raising_usd: i.set.raisingUsd },
        });
        break;
      case "employer":
        // Someone new takes their company as they are created.
        if (!who(i.who).startsWith("$")) people.push({ tool: "update_person", args: { person_id: who(i.who), company: company(i.company) } });
        break;
      case "interaction":
        talks.push({
          tool: "log_interaction",
          args: {
            person_id: who(i.who),
            type: i.type,
            summary: i.summary,
            occurred_on: i.occurredOn === today ? undefined : i.occurredOn,
            notes: i.notes || undefined,
            introduced_person_id: i.type === "intro" && i.introducedWho ? who(i.introducedWho) : undefined,
            follow_ups: i.followUps.length ? i.followUps.map((f) => ({ description: f.description, due_on: f.dueOn ?? undefined })) : undefined,
          },
        });
        break;
      case "deal":
        deals.push({
          tool: "set_deal_stage",
          args: {
            company: company(i.company),
            stage: i.stage,
            from: i.from ?? "none",
            revisit_on: i.revisitOn,
            pass_reason: i.passReason,
            source_person_id: i.source ? who(i.source) : undefined,
          },
        });
        break;
      case "reminder":
        if (i.flavor === "promise") rest.push({ tool: "add_follow_up", args: { person_id: who(i.who), description: i.reason, due_on: i.dueOn } });
        else {
          const reason = i.flavor === "waiting_on" ? `Waiting on ${nameOf(i.who)}: ${i.reason}` : i.reason;
          rest.push({ tool: "set_reminder", args: { person_id: who(i.who), due_on: i.dueOn, reason: reason.slice(0, 300) } });
        }
        break;
      case "complete":
        rest.push({ tool: "complete_follow_up", args: { follow_up_id: i.target.id } });
        break;
      case "fact":
        rest.push({ tool: "remember", args: { person_id: who(i.who), fact: i.fact } });
        break;
    }
  }
  return [...companies, ...people, ...talks, ...deals, ...rest];
}

export interface ExecuteContext {
  userId: string;
  source: "web" | "message";
  /** The turn to record under; a sentence from the web starts its own. */
  turnId?: string;
  sourceMessageId?: string | null;
  now: Date;
  tz: string;
}

export interface Executed {
  turnId: string;
  done: ToolOutcome[];
  total: number;
  /** Why the first call that failed did, in words for the owner; nothing after it was tried. */
  failed?: string;
}

/** A tool's error as the owner should read it: its first sentence, without ids. */
const forOwner = (text: string) => (/internal error|^Invalid arguments/.test(text) ? "That didn't save." : withoutIds(text).split(/(?<=[.!?])\s+(?=[A-Z])/)[0]);

/** "Dana Ruiz [1a2b3c4d]" as the owner reads it. */
export const withoutIds = (text: string) => text.replace(/ ?\[[0-9a-f]{8}\]/g, "");

/** The arguments that name a person, who may be one the plan creates. */
const PERSON_ARGS = ["person_id", "introduced_person_id", "source_person_id"];

export async function executePlan(plan: ConfirmedPlan, ctx: ExecuteContext): Promise<Executed> {
  const db = getDb();
  let { turnId } = ctx;
  if (!turnId) {
    const [turn] = await db.insert(agentTurns).values({ userId: ctx.userId, provider: WEB_PROVIDER, model: "capture" }).returning({ id: agentTurns.id });
    turnId = turn.id;
  }
  const toolCtx: ToolContext = { userId: ctx.userId, turnId, sourceMessageId: ctx.sourceMessageId ?? null, sourceKind: ctx.source, now: ctx.now, tz: ctx.tz };
  const calls = compilePlan(plan, localDate(ctx.now, ctx.tz));
  /** The ids of people just created, by the "$key" later calls name them with. */
  const ids = new Map<unknown, string>();
  const done: ToolOutcome[] = [];
  let failed: string | undefined;
  for (const [n, call] of calls.entries()) {
    const args = Object.fromEntries(Object.entries(call.args).map(([k, v]) => [k, PERSON_ARGS.includes(k) ? (ids.get(v) ?? v) : v]));
    const outcome = await executeToolCall({ id: `capture_${n}`, type: "function", function: { name: call.tool, arguments: JSON.stringify(args) } }, toolCtx);
    if (!outcome.ok) {
      failed = forOwner(outcome.text);
      break;
    }
    done.push(outcome);
    if (call.creates && outcome.undo?.kind === "delete_person") ids.set(`$${call.creates}`, outcome.undo.id);
  }
  if (ctx.source === "web") await db.update(agentTurns).set({ steps: done.length, ...(failed ? { error: failed.slice(0, 500) } : {}) }).where(eq(agentTurns.id, turnId));
  return { turnId, done, total: calls.length, ...(failed ? { failed } : {}) };
}
