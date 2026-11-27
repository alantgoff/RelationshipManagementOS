import Link from "next/link";
import type { LpStage } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { LogInteractionDialog } from "./LogInteractionDialog";
import { AdvanceLpButton, FollowUpDoneButton, ReminderControls } from "./QuickControls";

const URGENCY_STYLE: Record<NextStep["urgency"], string> = {
  now: "bg-red-50 text-red-800",
  soon: "bg-amber-50 text-amber-800",
  later: "bg-background text-muted",
};
const URGENCY_LABEL: Record<NextStep["urgency"], string> = { now: "Now", soon: "Soon", later: "Later" };

interface Props {
  personId: string;
  personName: string;
  steps: NextStep[];
  features: FeatureFlags;
  people: { id: string; fullName: string }[];
  /**
   * The person's LP stage as this page loaded it. "Move to <stage>" moves them
   * only from this stage, so a stale tap changes nothing; without it the
   * button is not offered.
   */
  currentStage?: LpStage | null;
}

/**
 * The decision model's answer for one person (spec 0004): the next step, why,
 * one-tap action, and up to two more. Actions follow the guided ramp (spec
 * 0003): a promise or reminder step shows without its control below its level.
 */
export function NextStepCard({ personId, personName, steps, features, people, currentStage }: Props) {
  const [next, ...rest] = steps;
  if (!next) return null;
  const more = rest.filter((s) => s.kind !== "all_good").slice(0, 2);
  return (
    <section className="card grid gap-3" aria-labelledby="next-step" data-testid="next-step">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1 min-w-0">
          <h2 id="next-step" className="text-xs font-medium uppercase tracking-wide text-muted">Next step</h2>
          <p className="font-medium" data-testid="next-step-title">
            {next.urgency !== "later" && <span className={`mr-2 rounded px-1.5 py-0.5 text-xs ${URGENCY_STYLE[next.urgency]}`}>{URGENCY_LABEL[next.urgency]}</span>}
            {next.title}
          </p>
          <p className="text-sm text-muted" data-testid="next-step-why">{next.why}</p>
        </div>
        <StepAction step={next} personId={personId} personName={personName} features={features} people={people} currentStage={currentStage} />
      </div>
      {more.length > 0 && (
        <ul className="grid gap-1 border-t border-border pt-2 text-sm" aria-label="Also">
          {more.map((s) => (
            <li key={`${s.kind}-${s.followUpId ?? s.reminderId ?? s.title}`}>
              <span className="text-muted">Also: </span>
              {s.title} <span className="text-xs text-muted">· {s.why}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StepAction({ step, personId, personName, features, people, currentStage }: { step: NextStep } & Omit<Props, "steps">) {
  const logTestId = `next-step-log-${personId}`;
  switch (step.kind) {
    case "keep_promise":
    case "promise_soon":
    case "open_promise":
      return features.followUps && step.followUpId ? <FollowUpDoneButton id={step.followUpId} /> : null;
    case "reminder":
      return features.reminders && step.reminderId ? <ReminderControls id={step.reminderId} /> : null;
    case "set_cadence":
      return <Link href={`/people/${personId}/edit`} className="btn">Set it</Link>;
    case "advance_lp":
    case "raise_next":
      return (
        <span className="flex flex-wrap gap-2">
          <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Log it" className="btn" testId={logTestId} />
          {step.nextStage && currentStage && <AdvanceLpButton personId={personId} from={currentStage} to={step.nextStage} />}
        </span>
      );
    case "reach_out":
    case "first_contact":
    case "meet_intro":
    case "close_intro_loop":
      return <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Done? Log it" className="btn" testId={logTestId} />;
    default:
      return null;
  }
}
