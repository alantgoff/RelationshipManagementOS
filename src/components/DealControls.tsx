"use client";

import { createContext, useContext, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { DEAL_STAGE_LABELS, type DealStage } from "@/domain/enums";
import { advanceDealStage, archiveCompany, clearDeal, restoreCompany, setDealSource, setDealStage } from "@/server/actions/companies";
import { BOARD_STAGES } from "./deal-display";
import { useAction } from "./QuickControls";
import { act } from "@/lib/act";

/** Says what a one-tap move did when it moved nothing. */
const MoveNotice = createContext<(text: string | null) => void>(() => {});

/**
 * Wrap whatever offers a one-tap deal move. A tap on a stale page moves
 * nothing, and the row it sat on may be elsewhere once the page refreshes, so
 * what happened is said here, above the content, where it stays.
 */
export function DealMoves({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <MoveNotice.Provider value={setNotice}>
      {/* Always in the page, so a screen reader announces the sentence when it arrives. */}
      <p role="status" data-testid="deal-move-notice" className={notice ? "rounded-md border border-border bg-card px-4 py-3 text-sm" : "sr-only"}>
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
  return (
    <button
      type="button"
      className={className}
      disabled={pending}
      onClick={() =>
        run(async () => {
          const { moved, stage } = await act(advanceDealStage, companyId, from, to);
          if (moved) say(null);
          else say(stage ? `${company} had already moved to ${DEAL_STAGE_LABELS[stage]}. Nothing changed.` : `${company} is no longer in your deal flow. Nothing changed.`);
        })
      }
    >
      {named ? `Move ${company} to ${DEAL_STAGE_LABELS[to]}` : <>Move to {DEAL_STAGE_LABELS[to]}<span className="sr-only"> for {company}</span></>}
    </button>
  );
}

/** A key that moves a closed select to another option, firing a change at each one it lands on. */
const stepsThrough = (e: KeyboardEvent) =>
  !e.altKey && !e.ctrlKey && !e.metaKey && (/^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(e.key) || (e.key.length === 1 && e.key !== " "));

/**
 * The stage picker on a company's deal card. A stage picked with the mouse or
 * by touch is saved at once. One reached with the keyboard is held until Enter
 * or until focus leaves: arrowing through a closed select passes through every
 * stage on the way, and saving each wrote a check-back date at Tracking and
 * made the company Portfolio at Invested. The picker is never disabled, so it
 * keeps focus while it saves.
 */
export function DealStageSelect({ companyId, value }: { companyId: string; value: DealStage }) {
  const { pending, run } = useAction();
  // What the picker shows while it differs from the saved stage: a choice held for Enter, or one on its way to the server.
  const [choice, setChoice] = useState<{ stage: DealStage; held: boolean } | null>(null);
  const stepping = useRef(false);
  // The saved stage changed under the picker (this save landed, a one-tap move, another tab): show it,
  // unless the owner is part-way through a keyboard choice of their own.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (choice && (!choice.held || choice.stage === value)) setChoice(null);
  }
  const save = (stage: DealStage) => {
    setChoice({ stage, held: false });
    run(async () => {
      try {
        await act(setDealStage, companyId, stage);
      } catch (err) {
        // Refused: back to the stage that is saved. useAction says why.
        setChoice((c) => (c?.held ? c : null));
        throw err;
      }
    });
  };
  const saveHeld = () => {
    if (choice?.held) save(choice.stage);
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <select
        className="input w-auto"
        aria-label="Deal stage"
        aria-busy={pending}
        value={choice?.stage ?? value}
        onPointerDown={() => (stepping.current = false)}
        onKeyDown={(e) => {
          stepping.current = stepsThrough(e);
          if (e.key === "Enter" && choice?.held) {
            e.preventDefault();
            saveHeld();
          }
        }}
        onChange={(e) => {
          const stage = e.target.value as DealStage;
          if (!stepping.current) save(stage);
          else setChoice(stage === value ? null : { stage, held: true });
        }}
        onBlur={() => {
          stepping.current = false;
          saveHeld();
        }}
      >
        {BOARD_STAGES.map((s) => (
          <option key={s} value={s}>{DEAL_STAGE_LABELS[s]}</option>
        ))}
      </select>
      {/* Always in the page, so a screen reader announces the hint when it arrives. */}
      <span role="status" data-testid="deal-stage-hint" className={choice?.held ? "text-xs text-muted" : "sr-only"}>
        {choice?.held ? "Press Enter to save" : ""}
      </span>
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

/** Who sent the deal: one of the owner's people, or nobody. */
export function DealSourceSelect({ companyId, value, people }: SourceProps) {
  const { pending, run } = useAction();
  const id = `deal-source-${companyId}`;
  // Someone archived since is not in the list, and is still who sent it.
  const listed = value == null || people.some((p) => p.id === value.id);
  return (
    <div>
      <label className="label" htmlFor={id}>Who sent it</label>
      <select id={id} className="input sm:w-auto" value={value?.id ?? ""} disabled={pending} onChange={(e) => run(() => act(setDealSource, companyId, e.target.value || null))}>
        <option value="">Nobody recorded</option>
        {!listed && <option value={value.id}>{value.name}</option>}
        {people.map((p) => (
          <option key={p.id} value={p.id}>{p.fullName}</option>
        ))}
      </select>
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
