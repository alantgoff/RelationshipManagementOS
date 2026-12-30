import { and, eq, inArray, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { people, tags } from "@/db/schema";
import type { LpStage, Role } from "@/domain/enums";
import { defaultCadenceForRoles } from "@/domain/health";
import { UserError } from "@/server/user-error";

type Db = ReturnType<typeof getDb>;
/** A database handle or a transaction handle. */
export type Executor = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The owner's own person, archived or not. Anyone else's is not found. */
export async function ownedPerson(db: Executor, userId: string, id: string) {
  const [row] = await db
    .select({ id: people.id, fullName: people.fullName, companyId: people.companyId, archivedAt: people.archivedAt })
    .from(people)
    .where(and(eq(people.id, id), eq(people.userId, userId)));
  if (!row) throw new UserError("Person not found");
  return row;
}

/** Ensure tags exist for this owner and return their ids. */
export async function upsertTags(db: Executor, userId: string, names: string[]): Promise<string[]> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (unique.length === 0) return [];
  await db
    .insert(tags)
    .values(unique.map((name) => ({ userId, name })))
    .onConflictDoNothing();
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.userId, userId), inArray(tags.name, unique)));
  return rows.map((r) => r.id);
}

/** Apply spec rules: default cadence from roles; committed stage adds committed_lp role. */
export function normalizePerson<T extends { roles: Role[]; cadenceDays?: number | null; lpStage?: LpStage | null }>(
  input: T,
  overrides: Partial<Record<Role, number>>,
): T {
  const roles = [...input.roles];
  if (input.lpStage === "committed" && !roles.includes("committed_lp")) roles.push("committed_lp");
  const cadenceDays = input.cadenceDays ?? defaultCadenceForRoles(roles, overrides);
  return { ...input, roles, cadenceDays };
}

/**
 * `cadence_set_at` for a write that stores `days` as the schedule (spec 0005
 * section 5): now only when the schedule really changes. Decided in SQL against
 * the schedule the row holds, so fixing a name, adding an email or saving the
 * same schedule again never restarts what the log has taught.
 */
export function cadenceClock(days: number | null) {
  return sql`case when ${people.cadenceDays} is distinct from ${days}::int then now() else ${people.cadenceSetAt} end`;
}
