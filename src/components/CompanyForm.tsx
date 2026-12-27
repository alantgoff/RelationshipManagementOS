"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { COMPANY_KINDS, COMPANY_KIND_LABELS, ROUNDS, ROUND_LABELS, type CompanyKind, type Round } from "@/domain/enums";
import { createCompany, setDealStage, updateCompany } from "@/server/actions/companies";
import type { CompanyInput } from "@/server/validation";
import { parseUsd } from "./deal-display";
import { act } from "@/lib/act";

export interface CompanyFormValues {
  id?: string;
  name: string;
  kind: CompanyKind;
  round: Round | "";
  sector: string;
  domain: string;
  location: string;
  /** As typed: "3M", "750k", "2,500,000". */
  raising: string;
  sourcePersonId: string;
  notes: string;
}

/** A new company is one the owner is looking at, unless they say otherwise. */
export const emptyCompany: CompanyFormValues = { name: "", kind: "startup", round: "", sector: "", domain: "", location: "", raising: "", sourcePersonId: "", notes: "" };

/** Kinds that can carry a deal: the round, the raise and who sent it belong to these. */
const DEAL_KINDS: readonly CompanyKind[] = ["startup", "portfolio"];

interface Props {
  initial: CompanyFormValues;
  /** The owner's people, for who sent it. */
  people: { id: string; fullName: string }[];
  /** The owner's companies: a name is theirs once, whatever the case, so a second one is caught before saving. */
  existing: { id: string; name: string }[];
  /** The company is in the deal flow, so it stays a startup or a portfolio company. */
  hasDeal?: boolean;
  /** What to call whoever sent it when they are not in `people`: archived since, or working at the company now. */
  sourceName?: string | null;
}

export function CompanyForm({ initial, people, existing, hasDeal = false, sourceName = null }: Props) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  // A new startup goes straight into the deal flow at New unless the owner unticks it.
  const [startDeal, setStartDeal] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof CompanyFormValues>(k: K, val: CompanyFormValues[K]) => setV((s) => ({ ...s, [k]: val }));
  const dealKind = DEAL_KINDS.includes(v.kind);
  const kinds = hasDeal ? DEAL_KINDS : COMPANY_KINDS;
  // Someone archived, or who joined the company, since is not in the list, and is still who sent it.
  const sourceListed = v.sourcePersonId === "" || people.some((p) => p.id === v.sourcePersonId);
  const typedName = v.name.trim().toLowerCase();
  const taken = existing.find((c) => c.id !== v.id && c.name.toLowerCase() === typedName);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const raisingUsd = parseUsd(v.raising);
    if (raisingUsd === undefined) {
      setError("Write what they are raising like 3M, 750k or 2,500,000.");
      return;
    }
    const input: CompanyInput = {
      name: v.name,
      kind: v.kind,
      round: v.round === "" ? null : v.round,
      sector: v.sector,
      domain: v.domain,
      location: v.location,
      raisingUsd,
      sourcePersonId: v.sourcePersonId === "" ? null : v.sourcePersonId,
      notes: v.notes,
    };
    start(async () => {
      try {
        let id = v.id;
        if (id) {
          await act(updateCompany, id, input);
        } else {
          ({ id } = await act(createCompany, input));
          // The company is saved whatever comes next: should this not land, its page offers "Start a deal".
          if (startDeal && v.kind === "startup") await act(setDealStage, id, "new").catch(() => undefined);
        }
        router.push(`/companies/${id}`);
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save");
      }
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4 md:grid-cols-2" aria-label={v.id ? "Edit company" : "New company"}>
      <div className="md:col-span-2">
        <label className="label" htmlFor="companyName">Name</label>
        <input id="companyName" className="input" required maxLength={200} placeholder="Halcyon" value={v.name} onChange={(e) => set("name", e.target.value)} aria-describedby={taken ? "name-taken" : undefined} />
        {taken && (
          <p id="name-taken" role="status" className="mt-1 text-sm text-muted">
            You already have <Link href={`/companies/${taken.id}`} className="underline">{taken.name}</Link>. Open it, or choose another name.
          </p>
        )}
      </div>
      <div>
        <label className="label" htmlFor="kind">What it is to you</label>
        <select id="kind" className="input" value={v.kind} onChange={(e) => set("kind", e.target.value as CompanyKind)} aria-describedby={hasDeal ? "kind-hint" : undefined}>
          {kinds.map((k) => (
            <option key={k} value={k}>{KIND_CHOICES[k]}</option>
          ))}
        </select>
        {hasDeal && <p id="kind-hint" className="mt-1 text-xs text-muted">It is in your deal flow, so it stays a startup or a portfolio company.</p>}
      </div>
      <Field id="sector" label="Sector" placeholder="Fintech, climate, dev tools" value={v.sector} onChange={(x) => set("sector", x)} />
      {dealKind && (
        <>
          <div>
            <label className="label" htmlFor="round">Round</label>
            <select id="round" className="input" value={v.round} onChange={(e) => set("round", e.target.value as Round | "")}>
              <option value="">Not known</option>
              {ROUNDS.map((r) => (
                <option key={r} value={r}>{ROUND_LABELS[r]}</option>
              ))}
            </select>
          </div>
          <Field id="raising" label="Raising (US dollars)" placeholder="3M" value={v.raising} onChange={(x) => set("raising", x)} />
          <div>
            <label className="label" htmlFor="sourcePersonId">Who sent it</label>
            <select id="sourcePersonId" className="input" value={v.sourcePersonId} onChange={(e) => set("sourcePersonId", e.target.value)}>
              <option value="">Nobody recorded</option>
              {!sourceListed && <option value={v.sourcePersonId}>{sourceName ?? "Someone you archived"}</option>}
              {people.map((p) => (
                <option key={p.id} value={p.id}>{p.fullName}</option>
              ))}
            </select>
          </div>
        </>
      )}
      <Field id="domain" label="Website" placeholder="halcyon.com" value={v.domain} onChange={(x) => set("domain", x)} />
      <Field id="location" label="Location" placeholder="Berlin" value={v.location} onChange={(x) => set("location", x)} />
      <div className="md:col-span-2">
        <label className="label" htmlFor="companyNotes">Notes</label>
        <textarea
          id="companyNotes"
          className="input min-h-28"
          placeholder="What they are building, why now, what would have to be true."
          value={v.notes}
          onChange={(e) => set("notes", e.target.value)}
        />
      </div>
      {!v.id && v.kind === "startup" && (
        <label className="md:col-span-2 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={startDeal} onChange={(e) => setStartDeal(e.target.checked)} />
          <span>
            Add it to your deal flow
            <span className="block text-xs text-muted">It starts at New on the Deals page. Untick to keep a record without a deal.</span>
          </span>
        </label>
      )}
      {error && <p role="alert" className="md:col-span-2 text-sm text-red-700">{error}</p>}
      <div className="md:col-span-2 flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={pending || taken != null}>
          {pending ? "Saving…" : v.id ? "Save changes" : "Create company"}
        </button>
        <button type="button" className="btn" onClick={() => router.back()}>Cancel</button>
      </div>
    </form>
  );
}

/** The kinds, said the way the owner would choose between them. */
const KIND_CHOICES: Record<CompanyKind, string> = {
  startup: `${COMPANY_KIND_LABELS.startup}: a company you're looking at, or might`,
  portfolio: `${COMPANY_KIND_LABELS.portfolio}: a company you've invested in`,
  investor: `${COMPANY_KIND_LABELS.investor}: another fund or angel group`,
  lp: `${COMPANY_KIND_LABELS.lp}: invests, or might, in your funds`,
  other: `${COMPANY_KIND_LABELS.other}: anywhere else people work`,
};

function Field({ id, label, value, onChange, placeholder }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
