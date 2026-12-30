"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  DEAL_SOURCE_QUALITIES,
  DEAL_STAGE_LABELS,
  LP_STAGES,
  LP_STAGE_LABELS,
  ROLE_LABELS,
  ROLE_ORDER,
  type DealSourceQuality,
  type DealStage,
  type LpStage,
  type Role,
} from "@/domain/enums";
import { defaultCadenceForRoles } from "@/domain/health";
import type { FeatureFlags } from "@/domain/progression";
import { createPerson, updatePerson } from "@/server/actions/people";
import type { PersonInput } from "@/server/validation";
import { act } from "@/lib/act";
import { companyEdit, type CompanyEdit } from "@/lib/company-name";
import { Field, SelectField, useFormAction } from "./FormParts";

export const emptyPerson = {
  fullName: "",
  preferredName: "",
  email: "",
  phone: "",
  company: "",
  title: "",
  location: "",
  howWeMet: "",
  notes: "",
  roles: [] as Role[],
  tags: "",
  cadenceDays: "",
  lpStage: "" as LpStage | "",
  dealSourceQuality: "" as DealSourceQuality | "",
};
type PersonFormValues = typeof emptyPerson & { id?: string };

/** The id goes along; the server's schema keeps only the fields it names. */
function toInput(v: PersonFormValues): PersonInput {
  return {
    ...v,
    tags: v.tags.split(",").map((t) => t.trim()).filter(Boolean),
    cadenceDays: v.cadenceDays === "" ? null : Number(v.cadenceDays),
    lpStage: v.lpStage || null,
    dealSourceQuality: v.dealSourceQuality || null,
  };
}

/** Plain-language cadences offered before custom days unlock. */
export const CADENCE_PRESETS: { days: number; label: string }[] = [
  { days: 14, label: "Every 2 weeks" },
  { days: 30, label: "Every month" },
  { days: 60, label: "Every 2 months" },
  { days: 90, label: "Every 3 months" },
];

type FormFeatures = Pick<FeatureFlags, "details" | "roles" | "customCadence" | "lpPipeline" | "dealSources">;

export function PersonForm({
  initial,
  cadenceOverrides = {},
  features,
  companies = [],
  leaves = null,
}: {
  initial: PersonFormValues;
  cadenceOverrides?: Partial<Record<Role, number>>;
  /** What the guided ramp has unlocked (spec 0003); hidden fields keep their values. */
  features: FormFeatures;
  /** Every name the owner's companies hold: offered in the Company box, and what a changed name is compared with. */
  companies?: readonly { name: string; archived: boolean }[];
  /** The deal that would have nobody attached if they moved: they are the only one there. */
  leaves?: { company: string; stage: DealStage } | null;
}) {
  const router = useRouter();
  // Before custom cadences unlock, a new person starts at "every month" so they show up on This week.
  const [v, setV] = useState(() => (!initial.id && !features.customCadence && initial.cadenceDays === "" ? { ...initial, cadenceDays: "30" } : initial));
  const { pending, error, setError, run } = useFormAction("Could not save");
  // The owner's answer when a changed company name could be a rename or a move. No default: only they know.
  const [companyChange, setCompanyChange] = useState<"rename" | "move" | null>(null);
  const [unanswered, setUnanswered] = useState(false);
  const firstChoice = useRef<HTMLInputElement>(null);
  const set = <K extends keyof PersonFormValues>(k: K, val: PersonFormValues[K]) => setV((s) => ({ ...s, [k]: val }));
  // On an edit, the company they are linked to is the one the form opened with.
  const linked = v.id ? initial.company.trim() : "";
  const typed = v.company.trim();
  const edit: CompanyEdit = linked && typed ? companyEdit(linked, typed, companies.map((c) => c.name)) : { kind: "same" };
  const moves = edit.kind === "existing" || (edit.kind === "new" && companyChange === "move");
  const suggestions = companies.filter((c) => !c.archived);
  const who = v.preferredName.trim() || v.fullName.trim().split(/\s+/)[0];
  const suggested = defaultCadenceForRoles(v.roles, cadenceOverrides);
  const isLp = features.lpPipeline && (v.roles.includes("prospective_lp") || v.roles.includes("committed_lp"));
  const isDealSource = features.dealSources && v.roles.includes("deal_source");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (edit.kind === "new" && !companyChange) {
      setUnanswered(true);
      // Save sits at the foot of a long form: bring the question back into view.
      firstChoice.current?.focus();
      return;
    }
    // A change of case or spacing alone is a correction of the company's name, so it needs no question.
    const change = edit.kind === "new" ? companyChange : edit.kind === "respell" ? "rename" : null;
    run(async () => {
      let id = v.id;
      if (id) await act(updatePerson, id, { ...toInput(v), companyWas: initial.company, ...(change ? { companyChange: change } : {}) });
      else ({ id } = await act(createPerson, toInput(v)));
      router.push(`/people/${id}`);
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4 md:grid-cols-2" aria-label={v.id ? "Edit person" : "New person"}>
      <div className="md:col-span-2">
        <label className="label" htmlFor="fullName">Full name</label>
        <input id="fullName" className="input" required placeholder="Priya Shah" value={v.fullName} onChange={(e) => set("fullName", e.target.value)} />
      </div>
      {/* Asked from level 1: for an investor a person without their company is half a record (spec 0007).
          The owner's own companies are offered, so a co-founder lands in the company that is already there. */}
      <div>
        <label className="label" htmlFor="company">Company</label>
        <input
          id="company"
          className="input"
          placeholder="Their startup, fund or firm, like Halcyon"
          value={v.company}
          onChange={(e) => set("company", e.target.value)}
          list={suggestions.length > 0 ? "company-names" : undefined}
          autoComplete="off"
        />
        {suggestions.length > 0 && (
          <datalist id="company-names">
            {suggestions.map((c) => <option key={c.name} value={c.name} />)}
          </datalist>
        )}
        {edit.kind === "existing" && (
          <p className="mt-1 text-sm text-muted" data-testid="company-change">
            Moves {who || "them"} to {edit.name}.{companies.some((c) => c.archived && c.name === edit.name) && " It is archived."}
          </p>
        )}
        {edit.kind === "respell" && (
          <p className="mt-1 text-sm text-muted" data-testid="company-change">Renames {linked} to {typed}, for everyone there.</p>
        )}
        {edit.kind === "new" && (
          <fieldset className="mt-2 grid gap-2" data-testid="company-change" aria-describedby={unanswered && !companyChange ? "company-change-missing" : undefined}>
            <legend className="mb-1 text-sm font-medium">Did {linked} change its name, or did {who || "they"} move?</legend>
            <label className="flex items-start gap-2 text-sm">
              <input ref={firstChoice} type="radio" name="companyChange" className="mt-1" checked={companyChange === "rename"} onChange={() => setCompanyChange("rename")} />
              <span>Rename {linked} to {typed}, for everyone there</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="companyChange" className="mt-1" checked={companyChange === "move"} onChange={() => setCompanyChange("move")} />
              <span>{who || "They"} moved to {typed}, a different company</span>
            </label>
            {unanswered && !companyChange && <p id="company-change-missing" role="alert" className="text-sm text-red-700">Choose one to save.</p>}
          </fieldset>
        )}
        {moves && leaves && (
          <p role="status" className="mt-1 text-sm" data-testid="deal-left-behind">
            {leaves.company}&apos;s deal ({DEAL_STAGE_LABELS[leaves.stage]}) stays there, with nobody attached.
          </p>
        )}
      </div>
      {features.details && (
        <>
          <Field id="title" label="Title" placeholder="Founder and CEO" value={v.title} onChange={(x) => set("title", x)} />
          <Field id="preferredName" label="Preferred name" value={v.preferredName} onChange={(x) => set("preferredName", x)} />
          <Field id="email" label="Email" type="email" value={v.email} onChange={(x) => set("email", x)} />
          <Field id="phone" label="Phone" value={v.phone} onChange={(x) => set("phone", x)} />
          <Field id="location" label="Location" value={v.location} onChange={(x) => set("location", x)} />
        </>
      )}
      {features.roles && (
      <div className="md:col-span-2">
        <span className="label">Roles</span>
        <div className="flex flex-wrap gap-2">
          {ROLE_ORDER.map((r) => (
            <label key={r} className={`btn cursor-pointer ${v.roles.includes(r) ? "btn-primary" : ""}`}>
              <input
                type="checkbox"
                className="sr-only"
                checked={v.roles.includes(r)}
                onChange={(e) => set("roles", e.target.checked ? [...v.roles, r] : v.roles.filter((x) => x !== r))}
              />
              {ROLE_LABELS[r]}
            </label>
          ))}
        </div>
      </div>
      )}
      {features.details && <Field id="tags" label="Tags (comma separated)" placeholder="fintech, seed, Berlin" value={v.tags} onChange={(x) => set("tags", x)} />}
      {features.customCadence ? (
        <Field
          id="cadenceDays"
          label="Cadence in days"
          type="number"
          min={1}
          inputMode="numeric"
          placeholder={suggested ? `Default ${suggested}` : "No cadence"}
          value={v.cadenceDays}
          onChange={(x) => set("cadenceDays", x)}
        />
      ) : (
        <SelectField id="cadenceDays" label="How often would you like to be in touch?" value={v.cadenceDays} onChange={(x) => set("cadenceDays", x)}>
          {CADENCE_PRESETS.map((c) => (
            <option key={c.days} value={String(c.days)}>{c.label}</option>
          ))}
          {v.cadenceDays && !CADENCE_PRESETS.some((c) => String(c.days) === v.cadenceDays) && (
            <option value={v.cadenceDays}>Every {v.cadenceDays} days</option>
          )}
          <option value="">No schedule, just keep a record</option>
        </SelectField>
      )}
      {isLp && (
        <SelectField id="lpStage" label="LP stage" value={v.lpStage} onChange={(x) => set("lpStage", x as LpStage | "")}>
          <option value="">Not set</option>
          {LP_STAGES.map((s) => (
            <option key={s} value={s}>{LP_STAGE_LABELS[s]}</option>
          ))}
        </SelectField>
      )}
      {isDealSource && (
        <SelectField id="dealSourceQuality" label="Deal-source quality" value={v.dealSourceQuality} onChange={(x) => set("dealSourceQuality", x as DealSourceQuality | "")}>
          <option value="">Not set</option>
          {DEAL_SOURCE_QUALITIES.map((q) => (
            <option key={q} value={q}>{q}</option>
          ))}
        </SelectField>
      )}
      {features.details && (
        <>
          <Field id="howWeMet" label="How we met" placeholder="A warm intro, a demo day, a cold email" value={v.howWeMet} onChange={(x) => set("howWeMet", x)} />
          <div className="md:col-span-2">
            <label className="label" htmlFor="notes">Notes</label>
            <textarea
              id="notes"
              className="input min-h-28"
              placeholder="What they're building or investing in, what they need, what you offered."
              value={v.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </div>
        </>
      )}
      {error && <p role="alert" className="md:col-span-2 text-sm text-red-700">{error}</p>}
      <div className="md:col-span-2 flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Saving…" : v.id ? "Save changes" : "Create person"}
        </button>
        <button type="button" className="btn" onClick={() => router.back()}>Cancel</button>
      </div>
    </form>
  );
}
