import Link from "next/link";
import { CopyButton } from "@/components/CopyButton";
import { DealBoard } from "@/components/DealBoard";
import { DealMoves } from "@/components/DealControls";
import { DealFlowLocked } from "@/components/DealFlowLocked";
import { OPEN_DEAL_STAGES, ROUNDS, ROUND_LABELS, type Round } from "@/domain/enums";
import { dealFlowText, dealsBoard, type DealRow } from "@/server/queries/companies";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

type Params = { round?: string; sector?: string };

const sameSector = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The sectors on the board as the owner wrote them, once each whatever the case. */
function sectorsOf(rows: DealRow[]): string[] {
  const seen: string[] = [];
  for (const r of rows) {
    const sector = r.sector?.trim();
    if (sector && !seen.some((s) => sameSector(s, sector))) seen.push(sector);
  }
  return seen.sort((a, b) => a.localeCompare(b));
}

export default async function DealsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const { features: f } = await getProgress();
  // One moment for both reads, so the notes and the board count the same days.
  const now = new Date();
  const [all, notes] = await Promise.all([dealsBoard(f, now), f.dealFlow ? dealFlowText(f, now) : null]);

  // No notes: the deal-flow tools are still locked.
  if (notes == null) {
    return (
      <div className="grid gap-6">
        <DealFlowLocked />
        {/* Data always shows (spec 0003): deals that exist are listed, without their controls. */}
        {all.length > 0 && <DealBoard rows={all} controls={false} />}
      </div>
    );
  }

  const sectors = sectorsOf(all);
  const round = (ROUNDS as readonly string[]).includes(sp.round ?? "") ? (sp.round as Round) : undefined;
  const sector = sectors.find((s) => sameSector(s, sp.sector ?? ""));
  const rows = all.filter((r) => (!round || r.round === round) && (!sector || (r.sector != null && sameSector(r.sector, sector))));
  const inPlay = all.filter((r) => OPEN_DEAL_STAGES.includes(r.stage)).length;
  const tracking = all.filter((r) => r.stage === "tracking").length;

  return (
    <div className="grid gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Deals</h1>
          <p className="text-sm text-muted">
            {all.length === 0
              ? "The companies you're looking at, from first call to decision."
              : `${inPlay} ${inPlay === 1 ? "company" : "companies"} in play${tracking > 0 ? `, ${tracking} to check back on` : ""}.`}
          </p>
        </div>
        <Link href="/companies/new" className="btn btn-primary">+ New company</Link>
      </header>

      {all.length === 0 ? (
        <section className="card grid gap-3" aria-labelledby="first-deal" data-testid="deals-empty">
          <h2 id="first-deal" className="text-base font-semibold">Your deal flow starts with one company</h2>
          <ol className="grid gap-1 text-sm text-muted list-decimal pl-5">
            <li>Add a company you&apos;re looking at. It starts at New.</li>
            <li>Move it stage by stage: Met, Diligence, Partner meeting, Term sheet, then Invested, Passed or Lost. Too early? Track it, with a date to check back.</li>
            <li>This page shows how long each company has sat at its stage and what it needs from you, with notes you can copy for the Monday meeting.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/companies/new" className="btn btn-primary">Add your first company</Link>
            <Link href="/companies?kind=startup" className="text-sm text-muted underline hover:text-foreground">Or start a deal with a startup you already know</Link>
          </div>
        </section>
      ) : (
        <>
          <section className="card grid gap-3" aria-labelledby="deal-flow-notes">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="deal-flow-notes" className="text-sm font-semibold">This week&apos;s deal flow</h2>
                <p className="text-xs text-muted">For the Monday meeting: what came in, what moved, and what is waiting on you.</p>
              </div>
              <CopyButton text={notes} />
            </div>
            <pre className="whitespace-pre-wrap break-words rounded-md bg-background px-3 py-2 font-sans text-sm" data-testid="deal-flow-notes">{notes}</pre>
          </section>

          <form className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter deals">
            <select name="round" className="input w-auto max-w-full" defaultValue={round ?? ""} aria-label="Round">
              <option value="">All rounds</option>
              {ROUNDS.map((r) => <option key={r} value={r}>{ROUND_LABELS[r]}</option>)}
            </select>
            <select name="sector" className="input w-auto max-w-full" defaultValue={sector ?? ""} aria-label="Sector">
              <option value="">All sectors</option>
              {sectors.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <button className="btn" type="submit">Apply</button>
            {(round || sector) && <Link href="/deals" className="px-1 text-sm text-muted underline hover:text-foreground">Clear</Link>}
          </form>

          {rows.length === 0 && <p className="card text-sm text-muted" data-testid="deals-no-match">No deals match. <Link href="/deals" className="underline">Show them all</Link>.</p>}
          <DealMoves>
            <DealBoard rows={rows} controls />
          </DealMoves>
        </>
      )}
    </div>
  );
}
