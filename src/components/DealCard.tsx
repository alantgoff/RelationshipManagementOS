import Link from "next/link";
import type { ReactNode } from "react";
import { shortDay } from "@/domain/calendar-days";
import { DEAL_NEXT } from "@/domain/deal-steps";
import { DEAL_STAGE_LABELS } from "@/domain/enums";
import type { CompanyDetail } from "@/server/queries/companies";
import { dealNeed, stageAge, usd } from "./deal-display";
import { AdvanceDealButton, ClearDealButton, DealMoves, DealSourceSelect, DealStageDetail, DealStageSelect, StartDealButton } from "./DealControls";
import { UrgencyChip } from "./NextStepCard";
import { PassToldButton } from "./QuickControls";

interface Props {
  detail: CompanyDetail;
  /** The deal-flow tools are unlocked and the company is not archived; without them the card only reads. */
  controls: boolean;
  /** The owner's people, for who sent it. */
  people: { id: string; fullName: string }[];
  /** Calendar days in the owner's timezone since the stage was set; null when the clock is unknown. */
  daysAtStage: number | null;
}

const HEADING = "text-xs font-medium uppercase tracking-wide text-muted";

/**
 * A company's deal (spec 0007 section 4): its stage and clock, the one-tap move
 * to the next stage, what it needs next and from whom, who sent it, what they
 * are raising, and the fact that travels with the stage (the day to check back,
 * or why it ended). A company with no deal offers to start one.
 */
export function DealCard({ detail, controls, people, daysAtStage }: Props) {
  const { company: c, source, lead, step } = detail;
  const stage = c.dealStage;

  if (!stage) {
    // A fund or an LP is not a deal; anywhere else the way in is one tap.
    if (!controls || c.kind === "investor" || c.kind === "lp") return null;
    return (
      <section className="card flex flex-wrap items-center justify-between gap-3" aria-labelledby="deal" data-testid="deal-card">
        <div className="grid gap-1">
          <h2 id="deal" className={HEADING}>Deal</h2>
          <p className="text-sm text-muted">
            {c.name} is not in your deal flow.{c.kind === "other" && " Starting a deal makes it a startup."}
          </p>
        </div>
        <StartDealButton companyId={c.id} />
      </section>
    );
  }

  const next = DEAL_NEXT[stage];
  // Under the stage's name: the day to check back while tracking, else how long it has been there.
  const clock = stage === "tracking" && c.revisitOn ? `Check back ${shortDay(c.revisitOn)}` : daysAtStage != null ? stageAge(stage, daysAtStage) : null;
  const need = dealNeed(step);
  const facts: ReactNode[] = [];
  if (controls) {
    facts.push(
      <div key="source">
        <DealSourceSelect companyId={c.id} value={source} people={people} />
        {source && <p className="mt-1 text-xs text-muted">Open <Link href={`/people/${source.id}`} className="underline hover:text-foreground">{source.name}</Link></p>}
      </div>,
    );
  } else if (source) {
    facts.push(<Fact key="source" label="Who sent it"><Link href={`/people/${source.id}`} className="hover:underline">{source.name}</Link></Fact>);
  }
  if (c.raisingUsd != null || controls) {
    facts.push(
      <Fact key="raising" label="Raising">
        {c.raisingUsd != null ? usd(c.raisingUsd) : <span className="text-muted">Not recorded</span>}
        {controls && <> · <Link href={`/companies/${c.id}/edit`} className="text-muted underline hover:text-foreground">{c.raisingUsd != null ? "Change" : "Add"}</Link></>}
      </Fact>,
    );
  }
  if (stage === "tracking") {
    if (controls) facts.push(<DealStageDetail key="tracking" companyId={c.id} stage="tracking" value={c.revisitOn} />);
    else if (c.revisitOn) facts.push(<Fact key="tracking" label="Check back on">{shortDay(c.revisitOn)}</Fact>);
  }
  if (stage === "passed" || stage === "lost") {
    if (controls) facts.push(<div key={stage} className="sm:col-span-2"><DealStageDetail companyId={c.id} stage={stage} value={c.passReason} /></div>);
    else if (c.passReason) facts.push(<Fact key={stage} label={stage === "passed" ? "Why you passed" : "Why it was lost"}>{c.passReason}</Fact>);
  }

  return (
    <DealMoves>
      <section className="card grid gap-3" aria-labelledby="deal" data-testid="deal-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h2 id="deal" className={HEADING}>Deal</h2>
            <p className="font-medium" data-testid="deal-stage">{DEAL_STAGE_LABELS[stage]}</p>
            {clock && <p className="text-sm text-muted" data-testid="deal-clock">{clock}</p>}
          </div>
          {controls && (
            <div className="flex flex-wrap gap-2">
              <DealStageSelect companyId={c.id} value={stage} />
              {next && <AdvanceDealButton companyId={c.id} company={c.name} from={stage} to={next} className="btn btn-primary" />}
            </div>
          )}
        </div>

        <div className="grid gap-1 border-t border-border pt-3 text-sm" data-testid="deal-next">
          {need && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                <span className="text-muted">Next: </span>
                <UrgencyChip urgency={need.urgency} />
                {need.title} <span className="text-xs text-muted">· {need.why}</span>
              </p>
              {/* A pass given on the call before it was recorded: one tap says so, here as on the founder's page. */}
              {controls && need.dealOffer === "told" && <PassToldButton companyId={c.id} />}
            </div>
          )}
          {lead ? (
            <p className="text-muted">Lead contact: <Link href={`/people/${lead.id}`} className="text-foreground hover:underline">{lead.name}</Link></p>
          ) : (
            <p className="text-muted">
              Nobody attached yet. <Link href={`/companies/${c.id}/people/new`} className="underline hover:text-foreground">Add who you&apos;re talking to</Link>
            </p>
          )}
        </div>

        {facts.length > 0 && <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">{facts}</div>}
        {controls && <div><ClearDealButton companyId={c.id} /></div>}
      </section>
    </DealMoves>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="label">{label}</p>
      <p className="text-sm">{children}</p>
    </div>
  );
}
