/**
 * What a company name typed on a person means for the company they are linked
 * to (spec 0007 section 1). Shared by the person form and the assistant, so
 * both ask the owner the same question in the same cases.
 */

/** A name as companies are told apart: trimmed and without case, like linkCompany and the unique index. */
export const companyKey = (name: string): string => name.trim().toLowerCase();

/** A name without case or any spacing: "HalcyonAI" and "halcyon ai" are one spelling. */
const spelling = (name: string): string => name.replace(/\s+/g, "").toLowerCase();

/** The same letters in the same case, spaced differently: "HalcyonAI" for "Halcyon AI". */
export const respacedOnly = (a: string, b: string): boolean => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

export type CompanyEdit =
  /** The linked company's name as it stands. */
  | { kind: "same" }
  /** Only case or spacing differs: a correction of the linked company's name. */
  | { kind: "respell" }
  /** Another company the owner already has, by its own spelling: the person moves there. */
  | { kind: "existing"; name: string }
  /** No company of the owner's holds this name: a rename or a move, and only the owner knows which. */
  | { kind: "new" };

/**
 * Compare the name typed (`typed`) with the company the person is linked to
 * (`linked`) and every name the owner's companies hold (`owned`, archived ones
 * included).
 */
export function companyEdit(linked: string, typed: string, owned: readonly string[]): CompanyEdit {
  if (typed.trim() === linked.trim()) return { kind: "same" };
  if (companyKey(typed) === companyKey(linked)) return { kind: "respell" };
  const other = owned.find((name) => companyKey(name) === companyKey(typed));
  if (other !== undefined) return { kind: "existing", name: other };
  return spelling(typed) === spelling(linked) ? { kind: "respell" } : { kind: "new" };
}
