import Link from "next/link";
import { DEAL_NEXT } from "@/domain/deal-steps";
import { DEAL_STAGE_LABELS, OPEN_DEAL_STAGES, type DealStage } from "@/domain/enums";
import { plural } from "@/domain/phrases";
import type { DealRow } from "@/server/queries/companies";
import { BOARD_STAGES, SETTLED_STAGES, dealNeed, roundAndSector, stageClock, usd } from "./deal-display";
import { AdvanceDealButton } from "./DealControls";
import { UrgencyChip } from "./NextStepCard";

/**
 * The pipeline as sections in stage order (spec 0007 section 4). The stages
 * being worked always show, so the shape of the pipeline is plain even where
 * it is empty; Tracking follows, by the day to check back; what is settled
 * stays folded. `controls` follows the guided ramp: without it the rows are
 * read-only.
 */
export function DealBoard({ rows, controls }: { rows: DealRow[]; controls: boolean }) {
  return (
    <div className="grid gap-4" data-testid="deal-board">
      {BOARD_STAGES.map((stage) => {
        const here = rows.filter((r) => r.stage === stage);
        const open = OPEN_DEAL_STAGES.includes(stage);
        if (here.length === 0 && !open) return null;
        const heading = (
          <>
            {DEAL_STAGE_LABELS[stage]} <span className="font-normal text-muted">({here.length})</span>
          </>
        );
        const list = (
          <ul className="divide-y divide-border border-t border-border">
            {here.map((r) => <DealItem key={r.companyId} row={r} controls={controls} />)}
          </ul>
        );
        if (SETTLED_STAGES.includes(stage)) {
          return (
            <details key={stage} className="card p-0 overflow-hidden" data-testid={`deals-${stage}`}>
              <summary className="cursor-pointer px-4 py-3 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
                {heading}
              </summary>
              {list}
            </details>
          );
        }
        return (
          <section key={stage} className="card p-0 overflow-hidden" aria-labelledby={`deals-${stage}`} data-testid={`deals-${stage}`}>
            <h2 id={`deals-${stage}`} className={`px-4 py-3 text-sm font-semibold ${here.length === 0 ? "text-muted" : ""}`}>{heading}</h2>
            {here.length > 0 && list}
          </section>
        );
      })}
    </div>
  );
}

function DealItem({ row: r, controls }: { row: DealRow; controls: boolean }) {
  const next: DealStage | null = DEAL_NEXT[r.stage];
  const facts = roundAndSector(r);
  const clock = stageClock(r.stage, r.daysAtStage, r.revisitOn);
  const step = dealNeed(r.step);
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="deal-row">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <Link href={`/companies/${r.companyId}`} className="font-medium hover:underline">{r.company}</Link>
          {facts && <span className="text-xs text-muted">{facts}</span>}
          {r.raisingUsd != null && <span className="text-xs text-muted">raising {usd(r.raisingUsd)}</span>}
        </div>
        <p className="mt-1 text-sm text-muted">
          {r.lead ? (
            <Link href={`/people/${r.lead.id}`} className="text-foreground hover:underline">{r.lead.name}</Link>
          ) : (
            <Link href={`/companies/${r.companyId}/people/new`} className="underline hover:text-foreground">Add who you&apos;re talking to</Link>
          )}
          {clock && <> · {clock}</>}
          {r.openAsks > 0 && <> · <Link href={`/companies/${r.companyId}#asks`} className="hover:underline" data-testid="deal-asks">{plural(r.openAsks, "ask")} open</Link></>}
          {r.source && <> · sent by <Link href={`/people/${r.source.id}`} className="hover:underline">{r.source.name}</Link></>}
        </p>
        {step && (
          <p className="mt-1 text-sm" data-testid="deal-next">
            <UrgencyChip urgency={step.urgency} />
            {step.title} <span className="text-xs text-muted">· {step.why}</span>
          </p>
        )}
        {r.passReason && <p className="mt-1 text-sm text-muted">Why: {r.passReason}</p>}
      </div>
      {controls && next && <AdvanceDealButton companyId={r.companyId} company={r.company} from={r.stage} to={next} />}
    </li>
  );
}
