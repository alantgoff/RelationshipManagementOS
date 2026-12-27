import { ZodError } from "zod";

/**
 * Something the owner asked for that the app refuses, in words written for
 * them ("You already have a company called Halcyon."). Anything else that goes
 * wrong is the app's own fault and is never shown as it is.
 */
export class UserError extends Error {
  override name = "UserError";
}

/** What the owner is told when the failure is not theirs to fix. */
export const NOT_SAVED = "That didn't save. Try again.";

/** Zod's own wording ("Too big: expected number to be <=3650") says what is wrong but not where. */
const ZOD_DEFAULT = /^(Invalid|Too (big|small)|Unrecognized|Expected)\b/;

/** "raisingUsd" as "Raising usd". */
function fieldLabel(path: PropertyKey[]): string | null {
  const key = [...path].reverse().find((part) => typeof part === "string");
  if (typeof key !== "string") return null;
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The words to show the owner for a failed action, or null when the failure is
 * not one they can act on. A message we wrote for a field stands alone ("Name
 * is required"); one of the validator's own is led by the field it is about.
 */
export function ownerWords(err: unknown): string | null {
  if (err instanceof UserError) return err.message;
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    if (!issue) return null;
    const field = fieldLabel(issue.path);
    return field && ZOD_DEFAULT.test(issue.message) ? `${field}: ${issue.message}` : issue.message;
  }
  return null;
}
