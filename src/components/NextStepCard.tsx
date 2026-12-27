import Link from "next/link";
import type { DealStage, LpStage } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { MoveCandidateButton } from "./AskControls";
import { AdvanceDealButton, DealMoves } from "./DealControls";
import { askHref } from "./deal-display";
import { LogInteractionDialog } from "./LogInteractionDialog";
import { AdvanceLpButton, FollowUpDoneButton, PassToldButton, ReminderControls, UseCadenceButton } from "./QuickControls";

const URGENCY_STYLE: Record<NextStep["urgency"], string> = {
  now: "bg-red-50 text-red-800",
  soon: "bg-amber-50 text-amber-800",
  later: "bg-background text-muted",
};
const URGENCY_LABEL: Record<NextStep["urgency"], string> = { now: "Now", soon: "Soon", later: "Later" };

/** "Now" or "Soon" ahead of a step's title; a step that can wait carries no chip. */
export function UrgencyChip({ urgency }: { urgency: NextStep["urgency"] }) {
  if (urgency === "later") return null;
  return <span className={`mr-2 rounded px-1.5 py-0.5 text-xs ${URGENCY_STYLE[urgency]}`}>{URGENCY_LABEL[urgency]}</span>;
}

/** A deal as the page loaded it: "Move Acme to Met" moves it only from this stage, so a stale tap changes nothing. */
export interface LoadedDeal {
  companyId: string;
  stage: DealStage;
}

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
  /**
   * The person's schedule in days as this page loaded it (null: none set). "Use
   * every 6 weeks" sets a suggested schedule only from this one, so a stale tap
   * changes nothing; without it the button is not offered.
   */
  currentCadence?: number | null;
  /** The deal at the person's company as this page loaded it; without it "Move <company> to <stage>" is not offered. */
  deal?: LoadedDeal | null;
}

/**
 * The decision model's answer for one person (spec 0004): the next step, why,
 * one-tap action, and up to two more. Actions follow the guided ramp (spec
 * 0003): a promise or reminder step shows without its control below its level.
 * A schedule the log suggests (spec 0005) is one tap wherever its step shows.
 */
export function NextStepCard({ personId, personName, steps, features, people, currentStage, currentCadence, deal }: Props) {
  const [next, ...rest] = steps;
  if (!next) return null;
  const more = rest.filter((s) => s.kind !== "all_good").slice(0, 2);
  return (
    <DealMoves>
      <section className="card grid gap-3" aria-labelledby="next-step" data-testid="next-step">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1 min-w-0">
            <h2 id="next-step" className="text-xs font-medium uppercase tracking-wide text-muted">Next step</h2>
            <p className="font-medium" data-testid="next-step-title">
              <UrgencyChip urgency={next.urgency} />
              {next.title}
            </p>
            <p className="text-sm text-muted" data-testid="next-step-why">{next.why}</p>
          </div>
          <StepAction step={next} personId={personId} personName={personName} features={features} people={people} currentStage={currentStage} currentCadence={currentCadence} deal={deal} />
        </div>
        {more.length > 0 && (
          <ul className="grid gap-1 border-t border-border pt-2 text-sm" aria-label="Also">
            {more.map((s) => (
              <li key={`${s.kind}-${s.followUpId ?? s.reminderId ?? s.title}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="text-muted">Also: </span>
                  {s.title} <span className="text-xs text-muted">· {s.why}</span>
                </span>
                {cadenceOffer(s, personId, currentCadence) ?? dealMoveOffer(s, features, deal) ?? askMoveOffer(s, features, personName)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </DealMoves>
  );
}

const editHref = (personId: string) => `/people/${personId}/edit`;

/** "Use every 6 weeks" for a step that suggests a schedule, with the edit page one link away; null when there is no one-tap offer. */
function cadenceOffer(step: NextStep, personId: string, currentCadence: number | null | undefined) {
  if (!step.suggestedCadence || currentCadence === undefined) return null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <UseCadenceButton personId={personId} from={currentCadence} to={step.suggestedCadence.days} label={step.suggestedCadence.label} />
      <Link href={editHref(personId)} className="text-sm text-muted underline hover:text-foreground">or choose</Link>
    </span>
  );
}

/**
 * "Move Acme to Met" for a step that proposes it (spec 0007), from the stage
 * the page loaded; null when the step proposes no move, the deal-flow tools are
 * locked, or the page did not load that company's deal.
 */
export function dealMoveOffer(step: NextStep, features: Pick<FeatureFlags, "dealFlow">, deal: LoadedDeal | null | undefined) {
  if (!features.dealFlow || !step.dealStageTo || !step.company || !deal || deal.companyId !== step.companyId) return null;
  return <AdvanceDealButton companyId={deal.companyId} company={step.company} from={deal.stage} to={step.dealStageTo} named />;
}

/** "Asked them" or "Intro made" for a step about someone put forward for an ask (spec 0008); null when the step offers no move. */
export function askMoveOffer(step: NextStep, features: Pick<FeatureFlags, "portfolio">, name: string) {
  if (!features.portfolio || !step.candidate) return null;
  return <MoveCandidateButton candidateId={step.candidate.id} name={name} from={step.candidate.from} to={step.candidate.to} />;
}

function StepAction({ step, personId, personName, features, people, currentStage, currentCadence, deal }: { step: NextStep } & Omit<Props, "steps">) {
  const logTestId = `next-step-log-${personId}`;
  switch (step.kind) {
    case "keep_promise":
    case "promise_soon":
    case "open_promise":
      return features.followUps && step.followUpId ? <FollowUpDoneButton id={step.followUpId} /> : null;
    case "reminder":
      return features.reminders && step.reminderId ? <ReminderControls id={step.reminderId} /> : null;
    case "set_cadence":
    case "fit_cadence":
      return cadenceOffer(step, personId, currentCadence) ?? <Link href={editHref(personId)} className="btn">Set it</Link>;
    case "advance_lp":
    case "raise_next":
      return (
        <span className="flex flex-wrap gap-2">
          <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Log it" className="btn" testId={logTestId} />
          {step.nextStage && currentStage && <AdvanceLpButton personId={personId} from={currentStage} to={step.nextStage} />}
        </span>
      );
    case "deal": {
      // A move the log has already earned is one tap. Otherwise the step is done by talking to them, with a second
      // way out where talking is not what is left: they already know it's a pass, or the choice is made on the deal.
      const move = dealMoveOffer(step, features, deal);
      if (move) return move;
      const log = <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Done? Log it" className="btn" testId={logTestId} />;
      if (!features.dealFlow || !step.companyId || !step.dealOffer) return log;
      return (
        <span className="flex flex-wrap gap-2">
          {step.dealOffer === "open" ? (
            <Link href={`/companies/${step.companyId}`} className="btn" data-testid={`open-deal-${step.companyId}`}>
              Open {step.company}&apos;s deal
            </Link>
          ) : (
            <PassToldButton companyId={step.companyId} />
          )}
          {log}
        </span>
      );
    }
    case "ask": {
      // Finding someone happens on the company's page. The rest is a word with this person: one tap once they are asked, or log it.
      const asks = step.companyId && step.askId && (
        <Link href={askHref(step.companyId, step.askId)} className="btn" data-testid={`open-ask-${step.askId}`}>{step.findSomeone ? "See who might help" : "Open the ask"}</Link>
      );
      if (step.findSomeone) return asks;
      return (
        <span className="flex flex-wrap gap-2">
          {askMoveOffer(step, features, personName) ?? (
            <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Done? Log it" className="btn" testId={logTestId} />
          )}
          {asks}
        </span>
      );
    }
    case "reach_out":
    case "slipping":
    case "first_contact":
    case "meet_intro":
    case "close_intro_loop":
    case "source_loop":
      return <LogInteractionDialog personId={personId} personName={personName} people={people} features={features} label="Done? Log it" className="btn" testId={logTestId} />;
    default:
      return null;
  }
}
