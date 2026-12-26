import Link from "next/link";
import { lastSpoke, roundAndSector } from "@/components/deal-display";
import { COMPANY_KINDS, COMPANY_KIND_LABELS, DEAL_STAGE_LABELS, type CompanyKind } from "@/domain/enums";
import { LEVELS } from "@/domain/progression";
import { safeTimeZone } from "@/lib/time";
import { listCompanies, type CompanyRow } from "@/server/queries/companies";
import { getProgress } from "@/server/queries/progress";
import { getSettings } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

type Params = { q?: string; kind?: string; archived?: string };

const CHIP = "rounded border border-border px-1.5 py-0.5 text-xs text-muted";

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const [{ features: f }, settings] = await Promise.all([getProgress(), getSettings()]);
  // Search, the kind filter and the archive arrive with the deal-flow tools; the list itself always shows (spec 0003).
  const kind = f.dealFlow && (COMPANY_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as CompanyKind) : undefined;
  const q = f.dealFlow ? sp.q?.trim() || undefined : undefined;
  const archived = f.dealFlow && sp.archived === "1";
  const rows = await listCompanies({ kind, q, archived });
  const now = new Date();
  const tz = safeTimeZone(settings.timezone);
  const unlocksAt = LEVELS.find((l) => l.unlocks.includes("dealFlow"))?.number;

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Companies <span className="text-muted text-base font-normal">({rows.length})</span></h1>
          <p className="text-sm text-muted">
            {f.dealFlow
              ? "Where the people you know work. Open one to see who you know there."
              : `Where the people you know work. Deals, search and the company form arrive at level ${unlocksAt}.`}
          </p>
        </div>
        {f.dealFlow && <Link href="/companies/new" className="btn btn-primary">+ New company</Link>}
      </header>

      {f.dealFlow && (
        <form className="card grid gap-2 sm:grid-cols-[1fr_auto_auto]" role="search">
          {archived && <input type="hidden" name="archived" value="1" />}
          <input name="q" className="input" placeholder="Search name, sector, website…" defaultValue={q ?? ""} aria-label="Search" />
          <select name="kind" className="input" defaultValue={kind ?? ""} aria-label="Kind">
            <option value="">All kinds</option>
            {COMPANY_KINDS.map((k) => <option key={k} value={k}>{COMPANY_KIND_LABELS[k]}</option>)}
          </select>
          <button className="btn" type="submit">Apply</button>
        </form>
      )}

      {rows.length === 0 ? (
        <p className="card text-sm text-muted" data-testid="companies-empty">
          {q || kind ? "No company matches. " : "No companies yet. One appears when you write it on a person. "}
          {f.dealFlow && <Link href="/companies/new" className="underline">Add a company</Link>}
          {f.dealFlow && "."}
        </p>
      ) : (
        <ul className="card p-0 divide-y divide-border overflow-hidden" data-testid="company-list">
          {rows.map((c) => <CompanyItem key={c.id} company={c} spoke={lastSpoke(c.lastContactAt, now, tz)} />)}
        </ul>
      )}

      {f.dealFlow && (
        <p className="text-xs text-muted">
          {archived ? <Link href="/companies" className="hover:underline">Hide archived</Link> : <Link href="/companies?archived=1" className="hover:underline">Show archived</Link>}
        </p>
      )}
    </div>
  );
}

/** One company: what it is, where its deal stands, how many people the owner knows there and when they last spoke (`spoke`). */
function CompanyItem({ company: c, spoke }: { company: CompanyRow; spoke: string }) {
  const known = c.peopleCount === 0 ? "nobody added yet" : `${c.peopleCount} ${c.peopleCount === 1 ? "person" : "people"} · ${spoke}`;
  const facts = [roundAndSector(c), known].filter(Boolean).join(" · ");
  return (
    <li className={`px-4 py-3 ${c.archivedAt ? "opacity-60" : ""}`} data-testid="company-row">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/companies/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
        <span className={CHIP}>{COMPANY_KIND_LABELS[c.kind]}</span>
        {c.dealStage && <span className={CHIP}>Deal: {DEAL_STAGE_LABELS[c.dealStage]}</span>}
        {c.archivedAt && <span className={CHIP}>Archived</span>}
      </div>
      <p className="mt-1 text-xs text-muted">{facts}</p>
    </li>
  );
}
