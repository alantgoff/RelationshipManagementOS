"use server";

import { unstable_rethrow } from "next/navigation";
import { NOT_SAVED, ownerWords } from "@/server/user-error";

export type Attempt<R> = { ok: true; value: R } | { ok: false; error: string };

/**
 * Runs one of the app's server actions for a page and hands a failure back as
 * words. A production build strips the message from anything a server action
 * throws, so a form that caught the error had only "an error occurred" to
 * show; a returned value arrives intact. The action is passed as it was
 * imported: it is one the page could already call, so this opens nothing.
 */
export async function attempt<A extends unknown[], R>(action: (...args: A) => Promise<R>, ...args: A): Promise<Attempt<R>> {
  if (typeof action !== "function") return { ok: false, error: NOT_SAVED };
  try {
    return { ok: true, value: await action(...args) };
  } catch (err) {
    // A redirect (to sign in) or a not-found is not a failure to report.
    unstable_rethrow(err);
    const words = ownerWords(err);
    if (!words) console.error("[action] failed", err);
    return { ok: false, error: words ?? NOT_SAVED };
  }
}
