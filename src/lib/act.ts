import { attempt } from "@/server/actions/attempt";

/** Fired in the browser each time an action succeeds: whatever an earlier refusal said at the foot of the page no longer applies. */
export const ACTION_OK = "rmos:action-ok";

/**
 * Calls a server action from a page. When the action refuses, this throws an
 * Error carrying the server's own words, so `catch (err) { err.message }`
 * shows the owner what to fix in a production build too (see `attempt`).
 */
export async function act<A extends unknown[], R>(action: (...args: A) => Promise<R>, ...args: A): Promise<R> {
  const result = await attempt(action, ...args);
  if (!result.ok) throw new Error(result.error);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ACTION_OK));
  return result.value;
}
