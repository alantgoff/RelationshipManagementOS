import { AsyncLocalStorage } from "node:async_hooks";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

export const clerkEnabled =
  Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && Boolean(process.env.CLERK_SECRET_KEY);

/**
 * The app on the owner's own computer: no accounts, one owner (DEV_USER_ID).
 * True in development without Clerk keys. A production build counts only when
 * ALLOW_DEV_AUTH=1 is set explicitly (the e2e suite, and the Mac app of spec
 * 0010, both on 127.0.0.1 only).
 */
export const onOwnComputer = (): boolean => !clerkEnabled && (process.env.NODE_ENV !== "production" || process.env.ALLOW_DEV_AUTH === "1");

/** The one owner of an app on their own computer. */
export const ownComputerUserId = (): string => process.env.DEV_USER_ID ?? "dev-user";

/** Who a headless run (a message, a cron job, an eval) acts for, and why. */
export interface AgentRunContext {
  userId: string;
  source: "channel" | "cron" | "eval" | "script";
}

const agentContext = new AsyncLocalStorage<AgentRunContext>();

/**
 * Run `fn` as the given owner. Used by webhook and cron routes after they have
 * resolved and verified the owner (e.g. a bound phone number). Every existing
 * query and action then scopes to this user through `requireUserId()`, so the
 * agent reuses the web app's owner-scoped data layer unchanged.
 */
export function runAsOwner<T>(userId: string, source: AgentRunContext["source"], fn: () => Promise<T>): Promise<T> {
  if (!userId) throw new Error("runAsOwner requires a user id");
  return agentContext.run({ userId, source }, fn);
}

/** The active headless run, if any. */
export function currentAgentRun(): AgentRunContext | undefined {
  return agentContext.getStore();
}

/**
 * Returns the current owner's user id. Every query and action must call this
 * and scope by the result; callers never pass a user id in.
 *
 * Resolution order:
 * 1. A headless agent run started with `runAsOwner()`.
 * 2. The Clerk session.
 * 3. The one owner of an app on their own computer (see onOwnComputer).
 */
export async function requireUserId(): Promise<string> {
  const run = agentContext.getStore();
  if (run) return run.userId;
  if (clerkEnabled) {
    const { userId } = await auth();
    if (!userId) redirect("/sign-in");
    return userId;
  }
  if (!onOwnComputer()) throw new Error("Clerk keys are required in production");
  return ownComputerUserId();
}

/**
 * The signed-in owner, or null. Never redirects: for shared chrome (the nav)
 * that also renders on the sign-in page.
 */
export async function currentUserId(): Promise<string | null> {
  const run = agentContext.getStore();
  if (run) return run.userId;
  if (clerkEnabled) return (await auth()).userId ?? null;
  return onOwnComputer() ? ownComputerUserId() : null;
}
