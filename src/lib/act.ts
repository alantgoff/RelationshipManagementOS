import { attempt } from "@/server/actions/attempt";

/** Fired in the browser each time an action succeeds: whatever an earlier refusal said at the foot of the page no longer applies. */
export const ACTION_OK = "rmos:action-ok";

/** Where the "What happened?" box leaves what it couldn't read, for the owner to send from the Assistant page. */
export const HAND_OVER = "rmos:ask";

/** The server could not be reached. The page still holds what the owner wrote, and must not be reloaded: there is nothing to load it from. */
export class NoConnection extends Error {
  constructor() {
    super("No connection, so that may not have saved. Try again once you're back online.");
  }
}

/**
 * Calls a server action from a page. When the action refuses, this throws an
 * Error carrying the server's own words, so `catch (err) { err.message }`
 * shows the owner what to fix in a production build too (see `attempt`).
 */
export async function act<A extends unknown[], R>(action: (...args: A) => Promise<R>, ...args: A): Promise<R> {
  const result = await attempt(action, ...args).catch((err) => {
    // What a browser throws when a request never got an answer.
    if (err instanceof TypeError || !navigator.onLine) throw new NoConnection();
    throw err;
  });
  if (!result.ok) throw new Error(result.error);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ACTION_OK));
  return result.value;
}
