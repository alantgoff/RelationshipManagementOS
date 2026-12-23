import { attempt } from "@/server/actions/attempt";

/**
 * Calls a server action from a page. When the action refuses, this throws an
 * Error carrying the server's own words, so `catch (err) { err.message }`
 * shows the owner what to fix in a production build too (see `attempt`).
 */
export async function act<A extends unknown[], R>(action: (...args: A) => Promise<R>, ...args: A): Promise<R> {
  const result = await attempt(action, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
