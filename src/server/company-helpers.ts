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
  void db; void userId; void name; void hintKind;
  throw new Error("linkCompany: not implemented");
}
