import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { getDb } from "@/db/client";
import { followUps, people, pendingActions, reminders, type Company } from "@/db/schema";
import { HEALTH_LABELS, LP_STAGE_LABELS, ROLE_LABELS, type CandidateState, type CompanyKind, type LpStage, type Role } from "@/domain/enums";
import { localDate, zonedTimeToUtc } from "@/lib/time";
import type { PersonRow } from "@/server/queries/people";
import type { PersonInput } from "@/server/validation";
import type { ToolName, toolSchemas } from "./tool-specs";

/** Shared types and helpers for the agent's tools (src/agent/tools.ts, read-tools.ts). */

export interface ToolContext {
  userId: string;
  turnId: string;
  /** The inbound message that caused this turn, for provenance; null for something typed on the web. */
  sourceMessageId: string | null;
  /** Where the owner's words came from (spec 0006 section 2); a message unless said. */
  sourceKind?: "message" | "web";
  now: Date;
  tz: string;
}

export type PersonFields = Partial<PersonInput>;

/** A company's own fields, as the company tools write them. */
export type CompanyFields = Partial<Pick<Company, "kind" | "round" | "sector" | "raisingUsd">>;
/** Everything a deal's move writes, its clocks included, with times as ISO text. */
export type DealState = Pick<Company, "kind" | "dealStage" | "revisitOn" | "kindBeforeWon" | "passReason" | "sourcePersonId"> &
  Record<"dealStageSince" | "revisitSetAt" | "passToldAt", string | null>;

/** A company the write turned from Other into `kind`, because of the roles it gave someone there. */
export interface RaisedKind {
  companyId: string;
  kind: CompanyKind;
}

export type UndoOp =
  /** Put the row back, or take it away, with nothing else to know. */
  | { kind: "delete_person" | "delete_reminder" | "reopen_follow_up" | "reopen_reminder" | "invalidate_fact" | "discard_draft" | "restore_draft"; id: string }
  /** `sourced`: the company an intro credited to its introducer (`personId`), and whether the intro started its deal. */
  | {
      kind: "delete_interaction";
      id: string;
      sourced?: { companyId: string; personId: string; startedDeal: boolean };
      /** Candidates the intro moved to introduced, with the state and the day they were at. */
      introduced?: { candidateId: string; from: CandidateState; since: string }[];
    }
  /** Legacy rows only: a full profile snapshot. New rows use restore_person_fields. */
  | { kind: "restore_person"; id: string; input: PersonInput }
  /** Put back only the fields the tool changed, and only where nobody has changed them since. */
  | { kind: "restore_person_fields"; id: string; before: PersonFields; after: PersonFields; raised?: RaisedKind }
  | {
      kind: "restore_lp";
      id: string;
      stage: LpStage | null;
      /** Roles the tool added; undo removes only these. */
      rolesAdded?: Role[];
      /** Roles the tool took off (leaving Committed); undo puts them back. */
      rolesRemoved?: Role[];
      raised?: RaisedKind;
      /** Legacy rows only: the full pre-turn role list. */
      roles?: Role[];
      commitmentUsd: number | null;
      /** State the tool left behind; undo is skipped if it changed since. */
      after?: { stage: LpStage | null; commitmentUsd: number | null };
    }
  /** A company the tool added: deleted while nothing hangs off it and it is as the tool left it. */
  | { kind: "delete_company"; id: string; after: CompanyFields }
  /** Put back what a tool changed on a company, where it still holds what the tool wrote. */
  | { kind: "restore_company"; id: string; before: CompanyFields; after: CompanyFields }
  | { kind: "restore_deal"; id: string; before: DealState; after: DealState }
  /** Undo "I sent it": remove the logged interaction and put the draft back to pending. */
  | { kind: "unapprove_draft"; id: string; interactionId: string };

export interface ToolOutcome {
  ok: boolean;
  /** What the model sees. */
  text: string;
  /** One line for the audit log, `why`, and `undo`. */
  summary: string;
  undo?: UndoOp;
  /** Set by draft_message so the runtime can show the draft to the owner. */
  draftId?: string;
}

/** An error whose message is written for the model. */
export class ToolUserError extends Error {}

export type Args<N extends ToolName> = z.infer<(typeof toolSchemas)[N]["input"]>;

/** 8-hex-character handle for an id: fewer tokens and fewer copy mistakes than a full UUID. */
export const shortId = (id: string) => id.replace(/-/g, "").slice(0, 8);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_RE = /^[0-9a-f]{6,32}$/i;

type IdTable = typeof people | typeof followUps | typeof reminders | typeof pendingActions;

/** Resolve a full UUID or a short handle to a full id owned by the user. */
export async function resolveId(table: IdTable, ref: string, userId: string, noun: string): Promise<string> {
  const clean = ref.trim().replace(/^\[|\]$/g, "").replace(/^(id|person|fu|rem|int|draft)[\s:_-]*/i, "").toLowerCase();
  const isUuid = UUID_RE.test(clean);
  if (isUuid || SHORT_RE.test(clean)) {
    const named = isUuid ? eq(table.id, clean) : sql`replace(${table.id}::text, '-', '') like ${clean + "%"}`;
    const rows = await getDb().select({ id: table.id }).from(table).where(and(eq(table.userId, userId), named)).limit(2);
    if (rows.length === 1) return rows[0].id;
    if (rows.length > 1) throw new ToolUserError(`The ${noun} id "${ref}" is ambiguous. Use the full id from get_person.`);
  }
  throw new ToolUserError(
    noun === "person"
      ? `No person with id "${ref}". Ids look like 1a2b3c4d and come from the working set or find_people; search with find_people first.`
      : `No ${noun} with id "${ref}". Use an id shown in the working set or get_person.`,
  );
}

export const resolvePerson = (ref: string, ctx: ToolContext) => resolveId(people, ref, ctx.userId, "person");

/** Only the fields that were given, so the rest are neither written nor put back by an undo. */
export function given<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export function money(n: number | null | undefined): string | undefined {
  return n == null ? undefined : `$${n.toLocaleString("en-US")}`;
}

/** One compact line per person, used by tools and the working set. */
export function personLine(p: PersonRow, tz: string): string {
  const roles = p.roles.map((r) => ROLE_LABELS[r]).join(", ");
  const contact = p.lastInteractionAt ? `last contact ${localDate(p.lastInteractionAt, tz)}` : "never contacted";
  const health = p.health === "never" ? contact : `${HEALTH_LABELS[p.health].toLowerCase()}, ${contact}`;
  const goesBy = p.preferredName && p.preferredName.trim() && p.preferredName.trim() !== p.fullName ? ` (goes by ${p.preferredName.trim()})` : "";
  return [
    `${p.fullName}${goesBy} [${shortId(p.id)}]`,
    roles || undefined,
    [p.title, p.company].filter(Boolean).join(" at ") || undefined,
    `${health}${p.cadenceDays ? `, every ${p.cadenceDays}d` : ""}`,
    p.lpStage ? `LP stage ${LP_STAGE_LABELS[p.lpStage]}` : undefined,
    money(p.lpCommitmentUsd),
    p.archivedAt ? "archived" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function noonOn(date: string | undefined, ctx: ToolContext): Date {
  return zonedTimeToUtc(date ?? localDate(ctx.now, ctx.tz), 12, 0, ctx.tz);
}

export function requireNotPast(date: string, ctx: ToolContext, what: string) {
  if (date < localDate(ctx.now, ctx.tz)) {
    throw new ToolUserError(`${what} ${date} is in the past (today is ${localDate(ctx.now, ctx.tz)}). Check the date math.`);
  }
}

/** Longest tool result the model sees; longer output is cut with a note (HA-7). */
export const MAX_TOOL_TEXT = 6_000;

export function capToolText(text: string, max = MAX_TOOL_TEXT): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf("\n", max);
  return `${text.slice(0, cut > max / 2 ? cut : max)}\n…(output cut to fit; narrow the request to see more)`;
}
