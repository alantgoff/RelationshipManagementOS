"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setShowAllFeatures } from "@/server/actions/progress";
import { act } from "@/lib/act";
import { reportActionError } from "./ActionError";

/** A quiet line on every page while the guided ramp is on (spec 0003): where you are, and the way out. */
export function RampFooter({ level, maxLevel, levelName }: { level: number; maxLevel: number; levelName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <footer className="mx-auto w-full max-w-5xl px-4 pb-6 text-xs text-muted" data-testid="ramp-footer">
      Level {level} of {maxLevel} · {levelName} ·{" "}
      <button
        type="button"
        className="underline hover:text-foreground"
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              await act(setShowAllFeatures, true);
              router.refresh();
            } catch (err) {
              reportActionError(err);
            }
          })
        }
      >
        Show everything
      </button>
    </footer>
  );
}
