import { ShowAllButton } from "./RampFooter";

/** Switch between the guided ramp (spec 0003) and showing every feature. */
export function GuidedRampSettings({ level, maxLevel, levelName, showAll }: { level: number; maxLevel: number; levelName: string; showAll: boolean }) {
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
          <ShowAllButton show={false}>Back to the guided ramp</ShowAllButton>
        ) : (
          level < maxLevel && <ShowAllButton show>Show everything now</ShowAllButton>
        )}
      </div>
    </div>
  );
}
