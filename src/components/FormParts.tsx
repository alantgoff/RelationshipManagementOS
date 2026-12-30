"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ComponentProps } from "react";

type FieldProps<T extends "input" | "select"> = Omit<ComponentProps<T>, "onChange"> & { id: string; label: string; onChange: (value: string) => void };

/** A text box, or an <input> of any other type, with its label above. */
export function Field({ id, label, onChange, ...input }: FieldProps<"input">) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input" onChange={(e) => onChange(e.target.value)} {...input} />
    </div>
  );
}

/** A picker with its label above; the options are its children. */
export function SelectField({ id, label, onChange, ...select }: FieldProps<"select">) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} className="input" onChange={(e) => onChange(e.target.value)} {...select} />
    </div>
  );
}

/**
 * Run a form's server action, then refresh the page it changed. `error` is the refusal for the form to show,
 * or `fallback` when it has no words. It goes when the next run ends: a form that wants it gone at once clears it first.
 */
export function useFormAction(fallback: string) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (work: () => Promise<unknown>) =>
    start(async () => {
      setError(null);
      try {
        await work();
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : fallback);
      }
    });
  return { pending, error, setError, run };
}
