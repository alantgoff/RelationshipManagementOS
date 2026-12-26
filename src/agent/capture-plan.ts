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
    people.push({ tool: "create_person", args: { full_name: fullName, ...(at ? { company: at } : {}), ...(title ? { title } : {}), ...(roles?.length ? { roles } : {}) }, creates: p.key });
    if (!roles?.length) people.push({ tool: "update_person", args: { person_id: `$${p.key}`, cadence_days: NEW_PERSON_CADENCE } });
  }
  for (const i of plan.items) {
    switch (i.kind) {
      case "company":
        companies.push({
          tool: "save_company",
          args: {
            company: company(i.company),
            ...(i.set.kind ? { kind: i.set.kind } : {}),
            ...(i.set.round ? { round: i.set.round } : {}),
            ...(i.set.sector ? { sector: i.set.sector } : {}),
            ...(i.set.raisingUsd !== undefined ? { raising_usd: i.set.raisingUsd } : {}),
          },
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
            ...(i.occurredOn !== today ? { occurred_on: i.occurredOn } : {}),
            ...(i.notes ? { notes: i.notes } : {}),
            ...(i.type === "intro" && i.introducedWho ? { introduced_person_id: who(i.introducedWho) } : {}),
            ...(i.followUps.length ? { follow_ups: i.followUps.map((f) => ({ description: f.description, ...(f.dueOn ? { due_on: f.dueOn } : {}) })) } : {}),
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
            ...(i.revisitOn ? { revisit_on: i.revisitOn } : {}),
            ...(i.passReason ? { pass_reason: i.passReason } : {}),
            ...(i.source ? { source_person_id: who(i.source) } : {}),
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

/** Put the ids of people just created where the plan named them. */
function fill(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return value.startsWith("$") ? (ids.get(value.slice(1)) ?? value) : value;
  return value;
}

export async function executePlan(plan: ConfirmedPlan, ctx: ExecuteContext): Promise<Executed> {
  const db = getDb();
  let { turnId } = ctx;
  if (!turnId) {
    const [turn] = await db.insert(agentTurns).values({ userId: ctx.userId, provider: WEB_PROVIDER, model: "capture" }).returning({ id: agentTurns.id });
    turnId = turn.id;
  }
  const toolCtx: ToolContext = { userId: ctx.userId, turnId, sourceMessageId: ctx.sourceMessageId ?? null, sourceKind: ctx.source, now: ctx.now, tz: ctx.tz };
  const calls = compilePlan(plan, localDate(ctx.now, ctx.tz));
  const ids = new Map<string, string>();
  const done: ToolOutcome[] = [];
  let failed: string | undefined;
  for (const [n, call] of calls.entries()) {
    const personArgs = ["person_id", "introduced_person_id", "source_person_id"];
    const args = Object.fromEntries(Object.entries(call.args).map(([k, v]) => [k, personArgs.includes(k) ? fill(v, ids) : v]));
    const outcome = await executeToolCall({ id: `capture_${n}`, type: "function", function: { name: call.tool, arguments: JSON.stringify(args) } }, toolCtx);
    if (!outcome.ok) {
      failed = forOwner(outcome.text);
      break;
    }
    done.push(outcome);
    if (call.creates && outcome.undo?.kind === "delete_person") ids.set(call.creates, outcome.undo.id);
  }
  if (ctx.source === "web") await db.update(agentTurns).set({ steps: done.length, ...(failed ? { error: failed.slice(0, 500) } : {}) }).where(eq(agentTurns.id, turnId));
  return { turnId, done, total: calls.length, ...(failed ? { failed } : {}) };
}
