"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { dueDateHint, suggestDueDate } from "@/domain/due-dates";
import { INTERACTION_TYPES, INTERACTION_TYPE_LABELS, type InteractionType } from "@/domain/enums";
import type { FeatureFlags } from "@/domain/progression";
import { reportActionError } from "@/components/ActionError";
import { logInteraction } from "@/server/actions/interactions";
import { act } from "@/lib/act";

interface Props {
  personId: string;
  personName: string;
  /** Other people, for the intro target picker. Without them the Intro type is not offered. */
  people?: { id: string; fullName: string }[];
  label?: string;
  className?: string;
  /** The open button's test id; defaults to `log-<personId>`. Give a second dialog for the same person its own. */
  testId?: string;
  /** What the guided ramp has unlocked (spec 0003): promises, notes and extra types, intros. */
  features: Pick<FeatureFlags, "followUps" | "richLogging" | "intros">;
}

/** The types offered before richer logging unlocks. */
const BASIC_TYPES: InteractionType[] = ["meeting", "call", "message", "email"];

interface FollowUpRow {
  description: string;
  dueAt: string;
  /** The owner set or cleared the date: it is theirs, and no longer follows the words. */
  dateEdited: boolean;
  /** Where a filled-in date was read from: "Due Fri, Dec 25 (from 'Friday')". */
  hint: string | null;
}

/** Today's calendar date where the owner is sitting, YYYY-MM-DD. */
function localToday(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The form is made when it is opened, so each person in a long list costs one button, and every opening starts afresh. */
export function LogInteractionDialog({ label = "Log interaction", className = "btn", testId, ...form }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-testid={testId ?? `log-${form.personId}`}>
        {label}
      </button>
      {open && <LogDialog {...form} onClose={() => setOpen(false)} />}
    </>
  );
}

function LogDialog({ personId, personName, people = [], features, onClose }: Omit<Props, "label" | "className" | "testId"> & { onClose: () => void }) {
  // An intro needs the picker to say who was introduced; rows without a people list don't offer it.
  const canIntro = features.intros && people.length > 0;
  const types = INTERACTION_TYPES.filter((t) => (t === "intro" ? canIntro : features.richLogging || BASIC_TYPES.includes(t)));
  // One page can hold several dialogs for the same person (header and next step), so ids come from useId.
  const uid = useId();
  const ids = { type: `${uid}-type`, date: `${uid}-date`, summary: `${uid}-summary`, intro: `${uid}-intro`, notes: `${uid}-notes`, dueHint: (i: number) => `${uid}-due-hint-${i}` };
  const ref = useRef<HTMLDialogElement>(null);
  const summaryBox = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<InteractionType>("meeting");
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(localToday);
  const [notes, setNotes] = useState("");
  const [introduced, setIntroduced] = useState("");
  const [followUps, setFollowUps] = useState<FollowUpRow[]>([]);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    summaryBox.current?.focus();
  }, []);

  const patchFollowUp = (i: number, patch: Partial<FollowUpRow>) => setFollowUps((rows) => rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  /**
   * A promise's words, and the day read out of them ("by Friday") while the
   * owner hasn't set a date of their own (spec 0005). The date follows the
   * words as they change, and goes when they stop naming a day. "Friday" is
   * the Friday after the conversation, so the words are read from the dialog's
   * date, not from today: a promise logged late can come out already overdue.
   */
  function readFollowUp(row: FollowUpRow, description: string, saidOn: string): FollowUpRow {
    if (row.dateEdited) return { ...row, description };
    const from = saidOn || localToday();
    const found = suggestDueDate(description, from);
    return { ...row, description, dueAt: found?.date ?? "", hint: found ? dueDateHint(found, from) : null };
  }

  function describeFollowUp(i: number, description: string) {
    // Decided on the row as it is when the update runs, so a row removed in the same moment can't hand its date to the next one.
    setFollowUps((rows) => rows.map((row, j) => (j === i ? readFollowUp(row, description, date) : row)));
  }

  /** The conversation's day changed: every date still read from its words is read again from the new day. */
  function changeDate(saidOn: string) {
    setDate(saidOn);
    setFollowUps((rows) => rows.map((row) => readFollowUp(row, row.description, saidOn)));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        await act(logInteraction, {
          personId,
          type,
          summary,
          occurredAt: new Date(`${date}T12:00:00`),
          notes,
          introducedPersonId: type === "intro" && introduced ? introduced : null,
          followUps: followUps
            .filter((f) => f.description.trim())
            .map((f) => ({ description: f.description, dueAt: f.dueAt ? new Date(`${f.dueAt}T12:00:00`) : null })),
        });
        ref.current?.close();
        router.refresh();
      } catch (err) {
        // Closed while it was saving: the form is gone, so the page says it did not save.
        if (!ref.current?.open) return reportActionError(err);
        setError(err instanceof Error ? err.message : "Could not save");
      }
    });
  }

  return (
    <dialog
      ref={ref}
      className="m-auto w-[min(100vw-2rem,32rem)] rounded-lg border border-border bg-card p-0 text-foreground backdrop:bg-black/40"
      onClose={onClose}
    >
      <form onSubmit={submit} className="grid gap-3 p-4" aria-label={`Log interaction with ${personName}`}>
        <h2 className="text-base font-semibold">Log interaction · {personName}</h2>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor={ids.type}>Type</label>
            <select id={ids.type} className="input" value={type} onChange={(e) => setType(e.target.value as InteractionType)}>
              {types.map((t) => (
                <option key={t} value={t}>{INTERACTION_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={ids.date}>Date</label>
            <input id={ids.date} className="input" type="date" value={date} onChange={(e) => changeDate(e.target.value)} required />
          </div>
        </div>
        <div>
          <label className="label" htmlFor={ids.summary}>Summary</label>
          <input id={ids.summary} className="input" value={summary} onChange={(e) => setSummary(e.target.value)} required maxLength={300} ref={summaryBox} />
        </div>
        {type === "intro" && canIntro && (
          <div>
            <label className="label" htmlFor={ids.intro}>Introduced to</label>
            <select id={ids.intro} className="input" value={introduced} onChange={(e) => setIntroduced(e.target.value)}>
              <option value="">Someone not in the app</option>
              {people.filter((p) => p.id !== personId).map((p) => (
                <option key={p.id} value={p.id}>{p.fullName}</option>
              ))}
            </select>
          </div>
        )}
        {features.richLogging && (
        <div>
          <label className="label" htmlFor={ids.notes}>Notes</label>
          <textarea id={ids.notes} className="input min-h-20" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        )}
        {features.followUps && (
        <fieldset className="grid gap-2">
          <legend className="label">Follow-ups (promises you made)</legend>
          {followUps.map((f, i) => (
            // Narrow screens: the promise gets the full width; its date and × go on the line below.
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
              <input
                className="input col-span-2 sm:col-span-1"
                placeholder="Send the deck"
                aria-label={`Follow-up ${i + 1}`}
                value={f.description}
                onChange={(e) => describeFollowUp(i, e.target.value)}
              />
              <input
                className="input sm:w-36"
                type="date"
                aria-label={`Follow-up ${i + 1} due date`}
                aria-describedby={f.hint ? ids.dueHint(i) : undefined}
                value={f.dueAt}
                onChange={(e) => patchFollowUp(i, { dueAt: e.target.value, dateEdited: true, hint: null })}
              />
              <button type="button" className="btn" aria-label="Remove follow-up" onClick={() => setFollowUps(followUps.filter((_, j) => j !== i))}>×</button>
              {f.hint && <p id={ids.dueHint(i)} className="col-span-full text-xs text-muted" data-testid="due-hint">{f.hint}</p>}
            </div>
          ))}
          <button type="button" className="btn w-fit" onClick={() => setFollowUps([...followUps, { description: "", dueAt: "", dateEdited: false, hint: null }])}>
            + Add follow-up
          </button>
        </fieldset>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </dialog>
  );
}
