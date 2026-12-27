"use client";

import { useEffect, useState } from "react";

/** Copies `text` to the clipboard in one tap, and says so for a moment. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      // No clipboard access (a page not served securely, a blocked permission): the text is on the page to select by hand.
      setState("failed");
    }
  }

  return (
    <button type="button" className="btn py-1 min-h-8" onClick={copy}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select the text to copy" : label}</span>
    </button>
  );
}
