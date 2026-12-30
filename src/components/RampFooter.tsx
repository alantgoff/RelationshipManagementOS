"use client";

import { useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { setShowAllFeatures } from "@/server/actions/progress";
import { act } from "@/lib/act";
import { reportActionError } from "./ActionError";

/** Turns showing every feature on (`show`), or goes back to the guided ramp (spec 0003). */
export function ShowAllButton({ show, className = "btn", children }: { show: boolean; className?: string; children: ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      try {
        await act(setShowAllFeatures, show);
        router.refresh();
      } catch (err) {
        reportActionError(err);
      }
    });
  return <button type="button" className={className} disabled={pending} onClick={save}>{children}</button>;
}

/** A quiet line on every page while the guided ramp is on (spec 0003): where you are, and the way out. */
export function RampFooter({ level, maxLevel, levelName }: { level: number; maxLevel: number; levelName: string }) {
  return (
    <footer className="mx-auto w-full max-w-5xl px-4 pb-6 text-xs text-muted" data-testid="ramp-footer">
      Level {level} of {maxLevel} · {levelName} ·{" "}
      <ShowAllButton show className="underline hover:text-foreground">Show everything</ShowAllButton>
    </footer>
  );
}
