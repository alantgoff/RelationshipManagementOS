import { and, eq, sql } from "drizzle-orm";
import { companies } from "@/db/schema";
import type { CompanyKind, Role } from "@/domain/enums";
import type { Executor } from "@/server/people-helpers";

/**
 * Companies are linked wherever a company name is written (spec 0007 section 1).
 * Not a server action: callers have already settled who the owner is.
 */

/** The kind a new company takes from the person it was written on: a founder first, then an LP, then an investor. */
export function kindForRoles(roles: readonly Role[]): CompanyKind {
  if (roles.includes("founder")) return "startup";
  if (roles.includes("prospective_lp") || roles.includes("committed_lp")) return "lp";
  if (roles.includes("co_investor")) return "investor";
  return "other";
}

/**
 * The owner's company of this name (compared without case, trimmed), created
 * with `hintKind` when they have none. Returns null for an empty name. The
 * returned name is the company's own spelling: write it to `people.company`.
 */
export async function linkCompany(
  db: Executor,
  userId: string,
  name: string | null | undefined,
  hintKind: CompanyKind = "other",
): Promise<{ id: string; name: string } | null> {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  // Insert first and let the unique index decide: two writes of a new name at once make one company,
  // and a company that is already there keeps its kind and its spelling.
  await db.insert(companies).values({ userId, name: trimmed, kind: hintKind }).onConflictDoNothing();
  const [row] = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(and(eq(companies.userId, userId), sql`lower(${companies.name}) = lower(${trimmed})`));
  return row ?? null;
}
