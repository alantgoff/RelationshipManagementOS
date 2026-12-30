"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { resolvePlan } from "@/domain/language/resolve";
import type { CapturePlan, PlanChoice, PlanChoices, PreviewLine } from "@/domain/language/types";
import { act, HAND_OVER } from "@/lib/act";
import { commitCapture, previewCapture, undoCapture, type Preview } from "@/server/actions/capture";

type Ask = NonNullable<PreviewLine["ask"]>;
/** What the owner picked for a person who needed settling: an option's id, "new" with a name, or nothing yet. */
type Pick = { option?: string; name?: string };
type Outcome = { turnId: string; text: string; error?: string };

interface CaptureBoxProps {
  label: string;
  /** Sentences the box can read at the owner's level (spec 0003). */
  hint: string;
  /** The person whose page this is on; a sentence there needs no name. */
  subjectId?: string;
}

function choiceFor(ask: Ask, pick: Pick | undefined, plan: CapturePlan): PlanChoice | null {
  const option = ask.kind === "new_name" ? "new" : pick?.option;
  if (!option) return null;
  if (option !== "new") return plan.people.some((p) => p.key === option) ? { ref: option } : { personId: option };
  const fullName = (pick?.name ?? ask.name ?? "").trim();
  return fullName ? { create: { fullName } } : null;
}

/**
 * "What happened?" (spec 0006 section 3): one field. Enter reads the sentence,
 * the owner checks the lines beside their own words, and Save writes exactly
 * those lines. A question is answered instead, and nothing is saved.
 */
export function CaptureBox({ label, hint, subjectId }: CaptureBoxProps) {
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [companies, setCompanies] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clear = () => {
    setPreview(null);
    setPicks({});
    setCompanies({});
    setOutcome(null);
    setNote(null);
    setError(null);
  };
  const run = (work: () => Promise<void>) =>
    start(async () => {
      setError(null);
      try {
        await work();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      }
    });

  const read = (answers: Record<string, string>) => run(async () => setPreview(await act(previewCapture, text, subjectId, answers)));
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pending || !text.trim()) return;
    clear();
    read({});
  };
  const pickCompany = (key: string, option: string) => {
    const answers = { ...companies, [key]: option };
    setCompanies(answers);
    read(answers);
  };

  const plan = preview?.kind === "plan" ? preview.plan : null;
  const lines = preview?.kind === "plan" ? preview.lines : [];
  const choices: PlanChoices = {};
  if (plan) {
    for (const { ask } of lines) {
      const choice = ask && ask.kind !== "company" ? choiceFor(ask, picks[ask.key], plan) : null;
      if (ask && choice) choices[ask.key] = choice;
    }
  }
  // An emptied name is an answer still owed, even for someone who would otherwise be added as written.
  const waiting = lines.some(({ ask }) => ask && !choices[ask.key]);
  const resolved = plan && plan.items.length > 0 && !waiting ? resolvePlan(plan, choices) : null;
  const confirmed = resolved && !("missing" in resolved) ? resolved : null;

  const save = () =>
    run(async () => {
      if (!confirmed) return;
      const { turnId, saved, total, failed } = await act(commitCapture, confirmed);
      if (failed && saved === 0) {
        // Nothing was written: the sentence stays, to be read again against what is there now.
        setPreview(null);
        setError(`Nothing was saved. ${failed}`);
      } else {
        clear();
        setText("");
        setOutcome(failed ? { turnId, text: `Saved ${saved} of ${total}.`, error: failed } : { turnId, text: "Saved." });
      }
      router.refresh();
    });
  const undo = (turnId: string) =>
    run(async () => {
      const { notes } = await act(undoCapture, turnId);
      setOutcome(null);
      setNote(["Undone.", ...notes.map((n) => `Note: ${n}.`)].join(" "));
      router.refresh();
    });

  return (
    <section className="card grid gap-3" aria-labelledby={`${id}-label`} data-testid="capture">
      <form onSubmit={onSubmit} className="grid gap-1">
        <label id={`${id}-label`} htmlFor={id} className="text-sm font-semibold">{label}</label>
        <input
          id={id}
          type="text"
          className="input"
          value={text}
          maxLength={2000}
          autoComplete="off"
          enterKeyHint="go"
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            setText(e.target.value);
            // What is on screen is always the reading of what is in the box.
            clear();
          }}
        />
        <p id={`${id}-hint`} className="text-xs text-muted">{hint}</p>
      </form>

      <div aria-live="polite" className="grid gap-3 empty:hidden">
        {pending && !preview && !outcome && <p className="text-sm text-muted">Reading…</p>}
        {preview?.kind === "answer" && (
          <div className="grid gap-1 text-sm" data-testid="capture-answer">
            {preview.lines.map((line, i) => <p key={i}>{line}</p>)}
          </div>
        )}
        {plan && (
          <div className="grid gap-3 border-t border-border pt-3" data-testid="capture-preview">
            {plan.items.length === 0 && <p className="text-sm">I couldn&apos;t read that. Try: Lunch with Maya today</p>}
            <ul className="grid gap-2 text-sm">
              {lines.map((line, i) => (
                <li key={i} className="grid gap-1" data-testid="capture-line">
                  <PreviewText line={line} quote={line.from !== lines[i - 1]?.from} />
                  {line.ask && (
                    <Question
                      ask={line.ask}
                      title={line.text}
                      disabled={pending}
                      pick={line.ask.kind === "company" ? { option: companies[line.ask.key] } : picks[line.ask.key]}
                      onPick={(pick) => (line.ask!.kind === "company" ? pickCompany(line.ask!.key, pick.option!) : setPicks({ ...picks, [line.ask!.key]: pick }))}
                    />
                  )}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              {plan.items.length > 0 && <button type="button" className="btn btn-primary" disabled={pending || !confirmed} onClick={save}>Save</button>}
              <button type="button" className="btn" disabled={pending} onClick={clear}>Cancel</button>
            </div>
          </div>
        )}
        {preview?.askAssistant && (
          <Link href="/assistant" className="btn w-fit" onClick={() => sessionStorage.setItem(HAND_OVER, text.trim())}>Ask your assistant</Link>
        )}
        {outcome && (
          <p className="text-sm" data-testid="capture-saved">
            {outcome.text}{outcome.error && ` ${outcome.error}`}{" "}
            <button type="button" className="font-medium underline" disabled={pending} onClick={() => undo(outcome.turnId)}>Undo</button>
          </p>
        )}
        {note && <p className="text-sm text-muted">{note}</p>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}

/** A line of the reading, beside the owner's words it came from. */
function PreviewText({ line, quote }: { line: PreviewLine; quote: boolean }) {
  return (
    <p className={`flex flex-wrap items-baseline gap-x-2 ${line.tone === "unread" ? "text-muted" : ""}`}>
      <span className="min-w-0 break-words">{line.text}</span>
      {line.from && quote && <span className="min-w-0 break-words text-xs text-muted">“{line.from}”</span>}
    </p>
  );
}

interface QuestionProps {
  ask: Ask;
  title: string;
  pick: Pick | undefined;
  disabled: boolean;
  onPick: (pick: Pick) => void;
}

function Question({ ask, title, pick, disabled, onPick }: QuestionProps) {
  const group = useId();
  const naming = ask.kind === "new_name" || (ask.kind !== "company" && pick?.option === "new");
  return (
    <div className="grid gap-2">
      {ask.options.length > 0 && (
        <fieldset disabled={disabled} className="flex flex-wrap gap-x-4 gap-y-1">
          <legend className="sr-only">{title}</legend>
          {ask.options.map((o) => (
            <label key={o.id} className="flex min-h-8 items-center gap-2">
              <input type="radio" name={group} value={o.id} checked={pick?.option === o.id} onChange={() => onPick({ ...pick, option: o.id })} />
              {o.label}
            </label>
          ))}
        </fieldset>
      )}
      {naming && (
        <label className="grid max-w-sm gap-1 text-xs text-muted">
          Their full name
          <input type="text" className="input" maxLength={200} disabled={disabled} value={pick?.name ?? ask.name ?? ""} onChange={(e) => onPick({ ...pick, name: e.target.value })} />
        </label>
      )}
    </div>
  );
}
