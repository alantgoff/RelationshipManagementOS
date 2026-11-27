"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { INTERACTION_TYPES, INTERACTION_TYPE_LABELS, type InteractionType } from "@/domain/enums";
import type { FeatureFlags } from "@/domain/progression";
import { toDateInput } from "@/lib/format";
import { logInteraction } from "@/server/actions/interactions";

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
}

export function LogInteractionDialog({ personId, personName, people = [], label = "Log interaction", className = "btn", testId, features }: Props) {
  // An intro needs the picker to say who was introduced; rows without a people list don't offer it.
  const canIntro = features.intros && people.length > 0;
  const types = INTERACTION_TYPES.filter((t) => (t === "intro" ? canIntro : features.richLogging || BASIC_TYPES.includes(t)));
  // One page can hold several dialogs for the same person (header and next step), so ids come from useId.
  const uid = useId();
  const ids = { type: `${uid}-type`, date: `${uid}-date`, summary: `${uid}-summary`, intro: `${uid}-intro`, notes: `${uid}-notes` };
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<InteractionType>("meeting");
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(toDateInput());
  const [notes, setNotes] = useState("");
  const [introduced, setIntroduced] = useState("");
  const [followUps, setFollowUps] = useState<FollowUpRow[]>([]);

  function reset() {
    setType("meeting");
    setSummary("");
    setDate(toDateInput());
    setNotes("");
    setIntroduced("");
    setFollowUps([]);
    setError(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        await logInteraction({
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
        reset();
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save");
      }
    });
  }

  return (
    <>
      <button type="button" className={className} onClick={() => ref.current?.showModal()} data-testid={testId ?? `log-${personId}`}>
        {label}
      </button>
      <dialog
        ref={ref}
        className="m-auto w-[min(100vw-2rem,32rem)] rounded-lg border border-border bg-card p-0 text-foreground backdrop:bg-black/40"
        onClose={reset}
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
              <input id={ids.date} className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
          </div>
          <div>
            <label className="label" htmlFor={ids.summary}>Summary</label>
            <input id={ids.summary} className="input" value={summary} onChange={(e) => setSummary(e.target.value)} required maxLength={300} autoFocus />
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
                  onChange={(e) => setFollowUps(followUps.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                />
                <input
                  className="input sm:w-36"
                  type="date"
                  aria-label={`Follow-up ${i + 1} due date`}
                  value={f.dueAt}
                  onChange={(e) => setFollowUps(followUps.map((x, j) => (j === i ? { ...x, dueAt: e.target.value } : x)))}
                />
                <button type="button" className="btn" aria-label="Remove follow-up" onClick={() => setFollowUps(followUps.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
            <button type="button" className="btn w-fit" onClick={() => setFollowUps([...followUps, { description: "", dueAt: "" }])}>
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
    </>
  );
}
