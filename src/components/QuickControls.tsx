"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ChangeEvent, type ComponentProps, type KeyboardEvent, type MouseEvent } from "react";
import { DEAL_SOURCE_QUALITIES, LP_STAGES, LP_STAGE_LABELS, type DealSourceQuality, type LpStage } from "@/domain/enums";
import { toDateInput } from "@/lib/format";
import { setCadence } from "@/server/actions/cadence";
import { markPassTold } from "@/server/actions/companies";
import { setFollowUpDone } from "@/server/actions/interactions";
import { advanceLpStage, archivePerson, restorePerson, setDealSourceQuality, setLpStage } from "@/server/actions/people";
import { completeReminder, createReminder, snoozeReminder } from "@/server/actions/reminders";
import { act, NoConnection } from "@/lib/act";
import { reportActionError } from "./ActionError";

/**
 * A double tap is one tap. The first saves and the page moves under the finger:
 * the button now names the next move, or the row below has slid into its place.
 * So for a moment after a save lands, a second click on the same spot is
 * dropped before anything sees it. Clicks elsewhere, and from the keyboard, are not.
 */
const SETTLE_MS = 500;
const SAME_SPOT_PX = 24;
type Spot = { x: number; y: number };
let lastClick: Spot | null = null;
let settled: (Spot & { until: number }) | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "click",
    (e) => {
      if (e.detail === 0) return void (lastClick = null);
      if (settled && performance.now() < settled.until && Math.hypot(e.clientX - settled.x, e.clientY - settled.y) <= SAME_SPOT_PX) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      lastClick = { x: e.clientX, y: e.clientY };
    },
    true,
  );
}

/** Run a server action, then refresh the page it changed. A refusal is told to the owner at the foot of the page. */
export function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const spot = useRef<Spot | null>(null);
  // Runs when the save has landed, and also when the control went away with it.
  useEffect(() => {
    if (!pending) return;
    return () => {
      if (spot.current) settled = { ...spot.current, until: performance.now() + SETTLE_MS };
    };
  }, [pending]);
  const run = (fn: () => Promise<unknown>) => {
    spot.current = lastClick;
    start(async () => {
      try {
        await fn();
      } catch (err) {
        reportActionError(err);
        // With no connection a refresh becomes a full page load, and the browser's own error page takes everything on this one with it.
        if (err instanceof NoConnection) return;
      }
      // Also after a refusal: the page may be stale, which is often why it was refused.
      router.refresh();
    });
  };
  return { pending, run };
}

/** A button that runs one server action. It waits only for its own: buttons that wait for each other share a useAction. */
export function ActionButton({ action, className = "btn", ...button }: { action: (e: MouseEvent) => Promise<unknown> } & ComponentProps<"button">) {
  const { pending, run } = useAction();
  return <button type="button" className={className} disabled={pending} onClick={(e) => run(() => action(e))} {...button} />;
}

/**
 * What a one-tap button does is what it said when it was pressed. Leaving a
 * picker saves the choice held there, and the page can catch up between the
 * press and the click, so the button under the pointer may already name the
 * stage after. Spread `onPointerDown` on the button and act on `taken(e)`.
 * (A click from the keyboard has no press, and acts on what is shown.)
 */
function usePressed<T>(shown: T) {
  const pressed = useRef<T | null>(null);
  return {
    onPointerDown: () => {
      pressed.current = shown;
    },
    taken: (e: MouseEvent): T => (e.detail > 0 && pressed.current ? pressed.current : shown),
  };
}

interface MoveButtonProps<T> extends Pick<ComponentProps<"button">, "className" | "children"> {
  /** The stage the page showed. */
  from: T;
  to: T;
  move: (from: T, to: T) => Promise<unknown>;
}

/** The one-tap move from one stage to another. */
export function MoveButton<T>({ from, to, move, ...button }: MoveButtonProps<T>) {
  const { onPointerDown, taken } = usePressed({ from, to });
  const action = (e: MouseEvent) => {
    const pressed = taken(e);
    return move(pressed.from, pressed.to);
  };
  return <ActionButton {...button} onPointerDown={onPointerDown} action={action} />;
}

/** A key that moves a closed select to another option, firing a change at each one it lands on. */
const stepsThrough = (e: KeyboardEvent) =>
  !e.altKey && !e.ctrlKey && !e.metaKey && (/^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(e.key) || (e.key.length === 1 && e.key !== " "));

/**
 * A picker that saves when a choice is made. One made with the mouse or by
 * touch is saved at once. One reached with the keyboard is held until Enter or
 * until focus leaves: arrowing through a closed select lands on every option on
 * the way, and saving each would write stages the owner never chose. The
 * picker is never disabled, so it keeps focus while it saves. `value` is what
 * is saved ("" for nothing); spread `select` onto the <select>.
 */
function useHeldChoice(value: string, write: (next: string) => Promise<unknown>) {
  const { pending, run } = useAction();
  // What the picker shows while it differs from what is saved: a choice held for Enter, or one on its way to the server.
  const [choice, setChoice] = useState<{ value: string; held: boolean } | null>(null);
  const stepping = useRef(false);
  // What is saved changed under the picker (this save landed, a one-tap move, another tab): show it,
  // unless the owner is part-way through a keyboard choice of their own.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (choice && (!choice.held || choice.value === value)) setChoice(null);
  }
  const save = (next: string) => {
    setChoice({ value: next, held: false });
    run(async () => {
      try {
        await write(next);
      } catch (err) {
        // Refused: back to what is saved. useAction says why.
        setChoice((c) => (c?.held ? c : null));
        throw err;
      }
    });
  };
  const saveHeld = () => {
    if (choice?.held) save(choice.value);
  };
  return {
    held: choice?.held === true,
    select: {
      value: choice?.value ?? value,
      "aria-busy": pending,
      onPointerDown: () => {
        stepping.current = false;
      },
      onKeyDown: (e: KeyboardEvent<HTMLSelectElement>) => {
        stepping.current = stepsThrough(e);
        if (e.key === "Enter" && choice?.held) {
          e.preventDefault();
          saveHeld();
        }
      },
      // A stepping key changes the value as it goes down. Once it is up, a change is no longer the keyboard's:
      // a pick by voice, by a switch or by anything else that sets the value is saved at once.
      onKeyUp: () => {
        stepping.current = false;
      },
      onChange: (e: ChangeEvent<HTMLSelectElement>) => {
        const next = e.target.value;
        if (!stepping.current) save(next);
        else setChoice(next === value ? null : { value: next, held: true });
      },
      onBlur: () => {
        stepping.current = false;
        saveHeld();
      },
    },
  };
}

interface HeldSelectProps extends ComponentProps<"select"> {
  value: string;
  write: (next: string) => Promise<unknown>;
  hintTestId?: string;
}

/** A picker that saves on a choice (`useHeldChoice`), and says when one is held so it is not mistaken for a saved one. */
export function HeldSelect({ value, write, hintTestId, className = "input w-auto", ...rest }: HeldSelectProps) {
  const { held, select } = useHeldChoice(value, write);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <select className={className} {...rest} {...select} />
      {/* Always in the page, so a screen reader announces it. */}
      <span role="status" data-testid={hintTestId} className={held ? "text-xs text-muted" : "sr-only"}>
        {held ? "Press Enter to save" : ""}
      </span>
    </span>
  );
}

interface FollowUpCheckboxProps {
  id: string;
  /** Whether the promise is kept, as the server last said. */
  done: boolean;
  label: string;
  /**
   * Show the promise without a control (spec 0003, "controls follow the level;
   * data always shows"): pass `readOnly={!features.followUps}` wherever a
   * promise is listed, so one the agent saved before level 2 still appears.
   */
  readOnly?: boolean;
}

/** A promise (follow-up) with a tick box, or read-only with its status below its level. */
export function FollowUpCheckbox({ readOnly = false, ...props }: FollowUpCheckboxProps) {
  if (!readOnly) return <FollowUpToggle {...props} />;
  const { done, label } = props;
  return (
    <span className="flex items-start gap-2 text-sm" data-testid="follow-up-readonly">
      <span className="mt-0.5 shrink-0 rounded border border-border px-1.5 text-xs text-muted">{done ? "Done" : "Open"}</span>
      <span className={done ? "line-through text-muted" : ""}>{label}</span>
    </span>
  );
}

function FollowUpToggle({ id, done, label }: Omit<FollowUpCheckboxProps, "readOnly">) {
  const { pending, run } = useAction();
  // Optimistic: show the tap at once, until the server's `done` changes (this
  // tap's refresh, or another control such as the next step's Mark done).
  const [tapped, setTapped] = useState<boolean | null>(null);
  const [seenDone, setSeenDone] = useState(done);
  if (seenDone !== done) {
    setSeenDone(done);
    setTapped(null);
  }
  const checked = tapped ?? done;
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 h-4 w-4"
        checked={checked}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          setTapped(next);
          run(() => act(setFollowUpDone, id, next));
        }}
        aria-label={`Mark "${label}" ${done ? "open" : "done"}`}
      />
      <span className={checked ? "line-through text-muted" : ""}>{label}</span>
    </label>
  );
}

/**
 * Done / Snooze for a reminder. `readOnly` renders nothing, for a reminder
 * listed below its level (pass `readOnly={!features.reminders}`); the row's
 * own text still shows the reminder (spec 0003).
 */
export function ReminderControls({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
  const { pending, run } = useAction();
  if (readOnly) return null;
  return (
    <span className="flex gap-1">
      <button type="button" className="btn py-1 min-h-8" disabled={pending} onClick={() => run(() => act(completeReminder, id))}>Done</button>
      <button type="button" className="btn py-1 min-h-8" disabled={pending} onClick={() => run(() => act(snoozeReminder, id, 7))}>Snooze 7d</button>
    </span>
  );
}

export function ReminderForm({ personId }: { personId: string }) {
  const { pending, run } = useAction();
  const [reason, setReason] = useState("");
  const [dueAt, setDueAt] = useState(() => toDateInput(new Date(Date.now() + 7 * 86_400_000)));
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await act(createReminder, { personId, reason, dueAt: new Date(`${dueAt}T09:00:00`) });
          setReason("");
        });
      }}
    >
      <input className="input flex-1 min-w-40" placeholder="Reminder reason" aria-label="Reminder reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
      <input className="input w-40" type="date" aria-label="Reminder date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} required />
      <button type="submit" className="btn" disabled={pending}>Add reminder</button>
    </form>
  );
}

export function LpStageSelect({ personId, value }: { personId: string; value: LpStage | null }) {
  const write = (next: string) => act(setLpStage, personId, (next || null) as LpStage | null);
  return (
    <HeldSelect aria-label="LP stage" value={value ?? ""} write={write} hintTestId="lp-stage-hint">
      <option value="">Stage not set</option>
      {LP_STAGES.map((s) => (
        <option key={s} value={s}>{LP_STAGE_LABELS[s]}</option>
      ))}
    </HeldSelect>
  );
}

export function DealQualitySelect({ personId, value }: { personId: string; value: DealSourceQuality | null }) {
  const write = (next: string) => act(setDealSourceQuality, personId, (next || null) as DealSourceQuality | null);
  return (
    <HeldSelect aria-label="Deal-source quality" value={value ?? ""} write={write}>
      <option value="">Quality not set</option>
      {DEAL_SOURCE_QUALITIES.map((q) => (
        <option key={q} value={q}>{q}</option>
      ))}
    </HeldSelect>
  );
}

export function ArchiveButton({ personId, archived }: { personId: string; archived: boolean }) {
  return <ActionButton action={() => act(archived ? restorePerson : archivePerson, personId)}>{archived ? "Restore" : "Archive"}</ActionButton>;
}

/** A promise kept: mark the follow-up done (from a next step). */
export function FollowUpDoneButton({ id }: { id: string }) {
  return <ActionButton action={() => act(setFollowUpDone, id, true)}>Mark done</ActionButton>;
}

/** On "Tell them it's a pass": the founder already knows (the pass is often recorded after the call that gave it). */
export function PassToldButton({ companyId }: { companyId: string }) {
  return <ActionButton data-testid={`pass-told-${companyId}`} action={() => act(markPassTold, companyId)}>Already told them</ActionButton>;
}

/**
 * Move an LP from the stage the page showed (`from`) to the stage a next step
 * aims for (`to`). The server moves them only if they are still at `from`, so
 * a tap on a stale page changes nothing; the refresh then shows where they are.
 */
export function AdvanceLpButton({ personId, from, to }: { personId: string; from: LpStage; to: LpStage }) {
  const move = (from: LpStage, to: LpStage) => act(advanceLpStage, personId, from, to);
  return <MoveButton from={from} to={to} move={move}>Move to {LP_STAGE_LABELS[to]}</MoveButton>;
}

/**
 * Set the schedule a next step suggests (`to` days, worded as `label`) from the
 * one the page showed (`from`; null when none is set). The server sets it only
 * while it is still `from`, so a tap on a stale page changes nothing.
 */
export function UseCadenceButton({ personId, from, to, label }: { personId: string; from: number | null; to: number; label: string }) {
  return <ActionButton action={() => act(setCadence, personId, from, to)}>Use {label}</ActionButton>;
}

/** A quiet way out on day one (spec 0003): archive someone added by mistake; their page can restore them. */
export function StopTrackingLink({ personId, name }: { personId: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="text-sm text-muted underline hover:text-foreground"
      disabled={pending}
      onClick={() =>
        start(async () => {
          try {
            await act(archivePerson, personId);
            router.push(`/people/${personId}`);
            router.refresh();
          } catch (err) {
            reportActionError(err);
          }
        })
      }
    >
      Stop tracking {name}
    </button>
  );
}
