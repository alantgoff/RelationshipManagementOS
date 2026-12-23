"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setShowAllFeatures } from "@/server/actions/progress";
import { act } from "@/lib/act";
import { reportActionError } from "./ActionError";

/** Switch between the guided ramp (spec 0003) and showing every feature. */
export function GuidedRampSettings({ level, maxLevel, levelName, showAll }: { level: number; maxLevel: number; levelName: string; showAll: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const toggle = (next: boolean) =>
    start(async () => {
      try {
        await act(setShowAllFeatures, next);
        router.refresh();
      } catch (err) {
        reportActionError(err);
      }
    });
  return (
    <div className="grid gap-2">
      <p className="text-sm text-muted">
        {showAll
          ? "Every feature is showing."
          : level >= maxLevel
            ? `Everything is unlocked (level ${level} of ${maxLevel}: ${levelName}).`
            : `The app grows with you: you're on level ${level} of ${maxLevel} (${levelName}). This week shows what unlocks next.`}
      </p>
      <div>
        {showAll ? (
          <button type="button" className="btn" disabled={pending} onClick={() => toggle(false)}>
            Back to the guided ramp
          </button>
        ) : (
          level < maxLevel && (
            <button type="button" className="btn" disabled={pending} onClick={() => toggle(true)}>
              Show everything now
            </button>
          )
        )}
      </div>
    </div>
  );
}
