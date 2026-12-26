"use client";

import { useEffect, useState } from "react";
import { ACTION_OK } from "@/lib/act";

const EVENT = "rmos:action-error";

/** Tell the owner a one-tap control did not save. Controls with no room of their own for a message use this. */
export function reportActionError(err: unknown): void {
  const message = err instanceof Error && err.message ? err.message : "That didn't save. Try again.";
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: message }));
}

/**
 * One place, at the foot of every page, where a failed tap says why. It stays
 * until it is dismissed, the next tap fails, or the next action succeeds: once
 * something has saved, the refusal is no longer news.
 */
export function ActionErrorToast() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const show = (e: Event) => setMessage((e as CustomEvent<string>).detail);
    const clear = () => setMessage(null);
    window.addEventListener(EVENT, show);
    window.addEventListener(ACTION_OK, clear);
    return () => {
      window.removeEventListener(EVENT, show);
      window.removeEventListener(ACTION_OK, clear);
    };
  }, []);
  if (!message) return null;
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-4" data-testid="action-error">
      <div role="alert" className="flex max-w-xl items-start gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 shadow-lg">
        <span>{message}</span>
        <button type="button" className="shrink-0 underline" onClick={() => setMessage(null)}>Dismiss</button>
      </div>
    </div>
  );
}
