"use client";

import { useId, useState } from "react";
import { ASK_KINDS, ASK_KIND_LABELS, CANDIDATE_MOVE_LABELS, CANDIDATE_NEXT, CANDIDATE_STATES, CANDIDATE_STATE_LABELS, type AskKind, type CandidateState } from "@/domain/enums";
import { act } from "@/lib/act";
import { addCandidate, closeAsk, createAsk, removeCandidate, reopenAsk, setCandidateState, updateAsk } from "@/server/actions/asks";
import type { AskFields } from "@/server/validation";
import { useMoveNotice } from "./DealControls";
import { Field, SelectField, useFormAction } from "./FormParts";
import { ActionButton, MoveButton, useAction } from "./QuickControls";

/**
 * Controls for what a company needs and who might help (spec 0008 section 4).
 * Shown with the portfolio tools; below their level the same asks read without
 * them.
 */

/** What an ask of each kind sounds like. */
const EXAMPLES: Record<AskKind, string> = {
  hire: "VP Sales",
  customer: "A design partner in logistics",
  investor: "A lead for the Series A",
  advice: "Someone who has priced usage-based software",
  other: "An office in Berlin for a month",
};

interface FormProps {
  /** The ask being edited; a new one has none. */
  initial?: AskFields;
  save: (fields: AskFields) => Promise<unknown>;
  onDone: () => void;
}

function AskForm({ initial, save, onDone }: FormProps) {
  const uid = useId();
  const { pending, error, setError, run } = useFormAction("That didn't save. Try again.");
  const [kind, setKind] = useState<AskKind>(initial?.kind ?? "hire");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [detail, setDetail] = useState(initial?.detail ?? "");
  return (
    <form
      className="grid gap-3 rounded-md border border-border p-3"
      data-testid="ask-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(async () => {
          await save({ kind, title, detail });
          onDone();
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[max-content_1fr]">
        <SelectField id={`${uid}-kind`} label="They need" className="input sm:w-auto" value={kind} onChange={(x) => setKind(x as AskKind)}>
          {ASK_KINDS.map((k) => <option key={k} value={k}>{ASK_KIND_LABELS[k]}</option>)}
        </SelectField>
        <Field id={`${uid}-title`} label="In a few words" value={title} onChange={setTitle} maxLength={200} placeholder={EXAMPLES[kind]} required autoFocus />
      </div>
      <div>
        <label className="label" htmlFor={`${uid}-detail`}>What would make someone right (optional)</label>
        <textarea id={`${uid}-detail`} className="input min-h-16" rows={2} value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={2000} />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={pending}>{initial ? "Save" : "Take it on"}</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

/** "+ Ask": opens the form in place. Names the company where a page holds several. */
export function AddAsk({ companyId, company, primary = false }: { companyId: string; company: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  if (open) return <AskForm save={(fields) => act(createAsk, { ...fields, companyId })} onDone={() => setOpen(false)} />;
  return (
    <div>
      <button type="button" className={`btn ${primary ? "btn-primary" : "py-1 min-h-8"}`} onClick={() => setOpen(true)}>
        + Ask<span className="sr-only"> for {company}</span>
      </button>
    </div>
  );
}

const QUIET_LINK = "text-sm text-muted underline hover:text-foreground";

/** An open ask's own controls: edit it, or close it as answered or no longer needed. */
export function AskActions({ askId, kind, title, detail }: { askId: string; kind: AskKind; title: string; detail: string | null }) {
  const { pending, run } = useAction();
  const [editing, setEditing] = useState(false);
  if (editing) return <AskForm initial={{ kind, title, detail }} save={(fields) => act(updateAsk, askId, fields)} onDone={() => setEditing(false)} />;
  const about = <span className="sr-only">: {title}</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <button type="button" className="btn py-1 min-h-8" disabled={pending} onClick={() => run(() => act(closeAsk, askId, "done"))}>Done{about}</button>
      <button type="button" className={QUIET_LINK} onClick={() => setEditing(true)}>Edit{about}</button>
      <button type="button" className={QUIET_LINK} disabled={pending} onClick={() => run(() => act(closeAsk, askId, "dropped"))}>No longer needed{about}</button>
    </div>
  );
}

export function ReopenAskButton({ askId, title }: { askId: string; title: string }) {
  return <ActionButton className={QUIET_LINK} action={() => act(reopenAsk, askId)}>Reopen<span className="sr-only">: {title}</span></ActionButton>;
}

/** Moves someone from the state the page showed, and says so when a tap on a stale page moved nothing. */
function useCandidateMove(candidateId: string, name: string) {
  const say = useMoveNotice();
  return async (from: CandidateState, to: CandidateState) => {
    const { moved, state } = await act(setCandidateState, candidateId, from, to);
    if (moved || state === to) say(null);
    else say(state ? `${name} was already at ${CANDIDATE_STATE_LABELS[state]}. Nothing changed.` : `${name} is no longer on this ask. Nothing changed.`);
  };
}

/** The one-tap move of someone on an ask: "Asked them", "Intro made", "They helped". */
export function MoveCandidateButton({ candidateId, name, from, to, className }: { candidateId: string; name: string; from: CandidateState; to: CandidateState; className?: string }) {
  const move = useCandidateMove(candidateId, name);
  return (
    <MoveButton from={from} to={to} move={move} className={className}>
      {CANDIDATE_MOVE_LABELS[to]}<span className="sr-only">: {name}</span>
    </MoveButton>
  );
}

/**
 * Everything the owner can say about someone on an ask: the next thing in one
 * tap, "No fit" beside it, and a way back from either. Someone who is still only
 * an idea can be taken off altogether.
 */
export function CandidateControls({ candidateId, name, state, introduced }: { candidateId: string; name: string; state: CandidateState; introduced: boolean }) {
  const { pending, run } = useAction();
  const say = useMoveNotice();
  const move = useCandidateMove(candidateId, name);
  const remove = async () => {
    const { state: left } = await act(removeCandidate, candidateId);
    say(left ? `${name} is already at ${CANDIDATE_STATE_LABELS[left]}, so they stay on this ask.` : null);
  };
  const next = CANDIDATE_NEXT[state];
  const about = <span className="sr-only">: {name}</span>;
  // One step back, for a tap that was a mistake. From "No fit" that is the intro, where one was made.
  const back: CandidateState | null = state === "idea" ? null : state === "no_fit" ? (introduced ? "introduced" : "idea") : CANDIDATE_STATES[CANDIDATE_STATES.indexOf(state) - 1];
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {next && <MoveCandidateButton candidateId={candidateId} name={name} from={state} to={next} className="btn py-1 min-h-8" />}
      {next && <button type="button" className={QUIET_LINK} disabled={pending} onClick={() => run(() => move(state, "no_fit"))}>No fit{about}</button>}
      {back && <button type="button" className={QUIET_LINK} disabled={pending} onClick={() => run(() => move(state, back))}>Back to {CANDIDATE_STATE_LABELS[back].toLowerCase()}{about}</button>}
      {state === "idea" && <button type="button" className={QUIET_LINK} disabled={pending} onClick={() => run(remove)}>Remove{about}</button>}
    </span>
  );
}

export function AddCandidateButton({ askId, personId, name }: { askId: string; personId: string; name: string }) {
  return (
    <ActionButton className="btn shrink-0 py-1 min-h-8" action={() => act(addCandidate, askId, personId)}>
      Add<span className="sr-only"> {name}</span>
    </ActionButton>
  );
}

/** Anyone in the network, not only those the app suggests. `people` is one list for every ask on the page, without those at the company; `already` are on this ask. */
export function AddSomeoneElse({ askId, title, people: everyone, already }: { askId: string; title: string; people: { id: string; fullName: string }[]; already: string[] }) {
  const { pending, run } = useAction();
  const [personId, setPersonId] = useState("");
  const people = everyone.filter((p) => !already.includes(p.id));
  if (people.length === 0) return null;
  // Added since it was picked: back to nobody.
  const picked = people.some((p) => p.id === personId) ? personId : "";
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (picked) run(() => act(addCandidate, askId, picked));
      }}
    >
      <select className="input max-w-full sm:w-auto" aria-label={`Someone else for ${title}`} value={picked} onChange={(e) => setPersonId(e.target.value)}>
        <option value="">Someone else you know</option>
        {people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
      </select>
      <button type="submit" className="btn" disabled={pending || !picked}>Add</button>
    </form>
  );
}
