import Link from "next/link";
import { ASK_KIND_LABELS } from "@/domain/enums";
import { ago } from "@/domain/phrases";
import type { AskCandidate, AskView, OpenAskView } from "@/server/queries/asks";
import { AddAsk, AddCandidateButton, AddSomeoneElse, AskActions, CandidateControls, ReopenAskButton } from "./AskControls";
import { askAnchor, candidateStanding, ownerDay } from "./deal-display";
import { DealMoves } from "./DealControls";

interface Props {
  company: { id: string; name: string };
  open: OpenAskView[];
  closed: AskView[];
  /** The portfolio tools are unlocked and the company takes asks; without them the section only reads. */
  controls: boolean;
  /** The owner's people who are not at the company. */
  people: { id: string; fullName: string }[];
  timeZone: string;
}

/**
 * What a company needs and who might help (spec 0008 section 4): each open ask
 * with the people on it, the next thing to do about each, and people who might
 * help. What was asked before stays folded, as the record.
 */
export function AsksSection({ company, open, closed, controls, people, timeZone }: Props) {
  if (!controls && open.length === 0 && closed.length === 0) return null;
  return (
    <DealMoves testId="ask-move-notice">
      <section id="asks" className="card grid scroll-mt-4 gap-4" aria-labelledby="asks-heading" data-testid="asks">
        <div className="grid gap-1">
          <h2 id="asks-heading" className="text-sm font-semibold">Asks{open.length > 0 && ` (${open.length})`}</h2>
          {open.length === 0 && (
            <p className="text-sm text-muted">
              {controls ? `What does ${company.name} need: a hire, a customer, an investor? Take it on, and find someone in your network.` : "Nothing open."}
            </p>
          )}
        </div>
        {open.length > 0 && (
          <ul className="grid gap-4">
            {open.map((a) => <OpenAsk key={a.id} ask={a} controls={controls} people={people} />)}
          </ul>
        )}
        {controls && <AddAsk companyId={company.id} company={company.name} primary={open.length === 0} />}
        {closed.length > 0 && (
          <details className="border-t border-border pt-3" data-testid="closed-asks">
            <summary className="cursor-pointer text-sm text-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">Closed ({closed.length})</summary>
            <ul className="mt-3 grid gap-3">
              {closed.map((a) => (
                <li key={a.id} className="grid gap-1 text-sm" data-testid="closed-ask">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      {a.title}{" "}
                      <span className="text-muted">
                        · {a.status === "done" ? "done" : "no longer needed"}{a.closedAt && ` ${ownerDay(a.closedAt, timeZone)}`}
                      </span>
                    </span>
                    {controls && <ReopenAskButton askId={a.id} title={a.title} />}
                  </div>
                  {/* An answered ask is when the owner knows whose intro did it. */}
                  <Candidates candidates={a.candidates} controls={controls && a.status === "done" ? (c) => c.state === "introduced" || c.state === "helped" || (c.state === "no_fit" && c.introduced) : () => false} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </DealMoves>
  );
}

function OpenAsk({ ask: a, controls, people }: { ask: OpenAskView; controls: boolean; people: Props["people"] }) {
  const on = new Set(a.candidates.map((c) => c.personId));
  return (
    <li id={askAnchor(a.id)} className="grid scroll-mt-4 gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0" data-testid="open-ask">
      <div className="grid gap-1">
        <h3 className="font-medium">{a.title}</h3>
        <p className="text-xs text-muted">{ASK_KIND_LABELS[a.kind]} · taken on {ago(a.daysOpen)}</p>
        {a.detail && <p className="whitespace-pre-wrap text-sm">{a.detail}</p>}
      </div>
      <Candidates candidates={a.candidates} controls={() => controls} />
      {controls && (
        <div className="grid gap-2 rounded-md bg-background p-3" data-testid="helpers">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted">People who might help</h4>
          {a.helpers.length === 0 ? (
            <p className="text-sm text-muted">
              {a.candidates.length > 0 ? "Nobody else stands out." : "Nobody stands out yet."} Roles, titles, tags and notes are what this reads; the more you write on people, the better it gets.
            </p>
          ) : (
            <ul className="grid gap-2">
              {a.helpers.map((h) => (
                <li key={h.personId} className="flex items-center justify-between gap-3" data-testid="helper">
                  <p className="min-w-0 text-sm">
                    <Link href={`/people/${h.personId}`} className="font-medium hover:underline wrap-anywhere">{h.name}</Link>{" "}
                    <span className="text-xs text-muted">{h.reason}</span>
                  </p>
                  <AddCandidateButton askId={a.id} personId={h.personId} name={h.name} />
                </li>
              ))}
            </ul>
          )}
          <AddSomeoneElse askId={a.id} title={a.title} people={people.filter((p) => !on.has(p.id))} />
        </div>
      )}
      {controls && <AskActions askId={a.id} kind={a.kind} title={a.title} detail={a.detail} />}
    </li>
  );
}

/** Who is on an ask, where each stands and for how long. */
function Candidates({ candidates, controls }: { candidates: AskCandidate[]; controls: (c: AskCandidate) => boolean }) {
  if (candidates.length === 0) return null;
  return (
    <ul className="grid gap-2">
      {candidates.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm" data-testid="candidate">
          <p>
            <Link href={`/people/${c.personId}`} className="font-medium hover:underline wrap-anywhere">{c.name}</Link>{" "}
            <span className="text-xs text-muted">
              · {candidateStanding(c.state, c.daysAtState)}{c.archived && " · archived"}{c.note && ` · ${c.note}`}
            </span>
          </p>
          {controls(c) && <CandidateControls candidateId={c.id} name={c.name} state={c.state} introduced={c.introduced} />}
        </li>
      ))}
    </ul>
  );
}
