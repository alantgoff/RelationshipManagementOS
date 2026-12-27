"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { DEAL_STAGE_LABELS, type DealStage } from "@/domain/enums";
import { advanceDealStage, archiveCompany, clearDeal, restoreCompany, setDealSource, setDealStage } from "@/server/actions/companies";
import { BOARD_STAGES } from "./deal-display";
import { HeldHint, useAction, useHeldChoice, usePressed } from "./QuickControls";
import { act } from "@/lib/act";

/** Says what a one-tap move did when it moved nothing. */
const MoveNotice = createContext<(text: string | null) => void>(() => {});
/** For a one-tap move of anything else that sits inside a DealMoves (someone on an ask). */
export const useMoveNotice = () => useContext(MoveNotice);

/**
 * Wrap whatever offers a one-tap move, of a deal or of someone on an ask. A tap on a stale page moves
 * nothing, and the row it sat on may be elsewhere once the page refreshes, so
 * what happened is said here, above the content, where it stays.
 */
export function DealMoves({ children, testId = "deal-move-notice" }: { children: ReactNode; testId?: string }) {
  const [notice, setNotice] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  // On a phone the button can be a screen below: bring the sentence to the owner, even when it is the same one again.
  const say = useCallback((text: string | null) => {
    setNotice(text);
    if (text) requestAnimationFrame(() => line.current?.scrollIntoView({ block: "nearest" }));
  }, []);
  return (
    <MoveNotice.Provider value={say}>
      {/* Always in the page, so a screen reader announces the sentence when it arrives. */}
      <p ref={line} role="status" data-testid={testId} className={notice ? "scroll-my-4 rounded-md border border-border bg-card px-4 py-3 text-sm" : "sr-only"}>
        {notice}
      </p>
      {children}
    </MoveNotice.Provider>
  );
}

interface AdvanceProps {
  companyId: string;
  company: string;
  /** The stage the page showed. */
  from: DealStage;
  to: DealStage;
  /** Name the company on the button ("Move Halcyon to Met"), where nothing around it does. */
  named?: boolean;
  className?: string;
}

/**
 * Move a deal from the stage the page showed (`from`) to `to`. The server moves
 * it only while it is still at `from`, so a tap on a stale page changes
 * nothing; the enclosing DealMoves then says where the deal is.
 */
export function AdvanceDealButton({ companyId, company, from, to, named = false, className = "btn" }: AdvanceProps) {
  const { pending, run } = useAction();
  const say = useContext(MoveNotice);
  const { onPointerDown, taken } = usePressed({ from, to });
  return (
    <button
      type="button"
      className={className}
      disabled={pending}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        const move = taken(e);
        run(async () => {
          const { moved, stage } = await act(advanceDealStage, companyId, move.from, move.to);
          // Already where the button would have put it (the picker beside it got there first): nothing to explain.
          if (moved || stage === move.to) say(null);
          else say(stage ? `${company} had already moved to ${DEAL_STAGE_LABELS[stage]}. Nothing changed.` : `${company} is no longer in your deal flow. Nothing changed.`);
        });
      }}
    >
      {named ? `Move ${company} to ${DEAL_STAGE_LABELS[to]}` : <>Move to {DEAL_STAGE_LABELS[to]}<span className="sr-only"> for {company}</span></>}
    </button>
  );
}

/**
 * The stage picker on a company's deal card. A stage reached with the keyboard
 * is held until Enter or until focus leaves (`useHeldChoice`): saving each
 * stage on the way wrote a check-back date at Tracking and made the company
 * Portfolio at Invested.
 */
export function DealStageSelect({ companyId, value }: { companyId: string; value: DealStage }) {
  const { held, select } = useHeldChoice(value, (stage) => act(setDealStage, companyId, stage as DealStage));
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <select className="input w-auto" aria-label="Deal stage" {...select}>
        {BOARD_STAGES.map((s) => (
          <option key={s} value={s}>{DEAL_STAGE_LABELS[s]}</option>
        ))}
      </select>
      <HeldHint held={held} testId="deal-stage-hint" />
    </span>
  );
}

export function StartDealButton({ companyId }: { companyId: string }) {
  const { pending, run } = useAction();
  return (
    <button type="button" className="btn btn-primary" disabled={pending} onClick={() => run(() => act(setDealStage, companyId, "new"))}>
      Start a deal
    </button>
  );
}

/** Takes the company out of the deal flow; the company, who sent it and what it is raising stay. */
export function ClearDealButton({ companyId }: { companyId: string }) {
  const { pending, run } = useAction();
  return (
    <button type="button" className="text-sm text-muted underline hover:text-foreground" disabled={pending} onClick={() => run(() => act(clearDeal, companyId))}>
      Remove from deal flow
    </button>
  );
}

/**
 * One fact that travels with a stage: the day to check back while tracking, or
 * why a deal ended. Saved with its own button, since a date typed by hand
 * passes through other dates on the way.
 */
export function DealStageDetail({ companyId, stage, value }: { companyId: string; stage: "tracking" | "passed" | "lost"; value: string | null }) {
  const { pending, run } = useAction();
  const [typed, setTyped] = useState(value ?? "");
  // The server's value changed under the field (a stage move, another tab): show it.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setTyped(value ?? "");
  }
  const tracking = stage === "tracking";
  const label = tracking ? "Check back on" : stage === "passed" ? "Why you passed" : "Why it was lost";
  const id = `deal-detail-${companyId}`;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => act(setDealStage, companyId, stage, tracking ? { revisitOn: typed } : { passReason: typed }));
      }}
    >
      <div className={tracking ? "" : "min-w-0 flex-1 basis-56"}>
        <label className="label" htmlFor={id}>{label}</label>
        {tracking ? (
          <input id={id} className="input w-44" type="date" value={typed} onChange={(e) => setTyped(e.target.value)} required />
        ) : (
          <input id={id} className="input" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={500} placeholder="Too early, the market, the round was full" />
        )}
      </div>
      <button type="submit" className="btn" disabled={pending || typed === (value ?? "")}>Save</button>
    </form>
  );
}

interface SourceProps {
  companyId: string;
  /** Who sent the deal, as the page loaded it. */
  value: { id: string; name: string } | null;
  people: { id: string; fullName: string }[];
}

/**
 * Who sent the deal: one of the owner's people who is not at the company
 * itself, or nobody. `people` is already without the company's own people.
 */
export function DealSourceSelect({ companyId, value, people }: SourceProps) {
  const { held, select } = useHeldChoice(value?.id ?? "", (personId) => act(setDealSource, companyId, personId || null));
  const id = `deal-source-${companyId}`;
  // Someone archived since is not in the list, and is still who sent it.
  const listed = value == null || people.some((p) => p.id === value.id);
  return (
    <div>
      <label className="label" htmlFor={id}>Who sent it</label>
      <span className="inline-flex flex-wrap items-center gap-2">
        <select id={id} className="input sm:w-auto" {...select}>
          <option value="">Nobody recorded</option>
          {!listed && <option value={value.id}>{value.name}</option>}
          {people.map((p) => (
            <option key={p.id} value={p.id}>{p.fullName}</option>
          ))}
        </select>
        <HeldHint held={held} testId="deal-source-hint" />
      </span>
    </div>
  );
}

export function CompanyArchiveButton({ companyId, archived }: { companyId: string; archived: boolean }) {
  const { pending, run } = useAction();
  return (
    <button type="button" className="btn" disabled={pending} onClick={() => run(() => (archived ? act(restoreCompany, companyId) : act(archiveCompany, companyId)))}>
      {archived ? "Restore" : "Archive"}
    </button>
  );
}
