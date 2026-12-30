import Link from "next/link";
import { DealFlowLocked } from "@/components/DealFlowLocked";
import { IntelligenceTable } from "@/components/IntelligenceTable";
import { companiesTable, dealsTable, networkOf, peopleTable } from "@/components/intelligence-view";
import { NetworkGraph } from "@/components/NetworkGraph";
import { layoutNetwork } from "@/domain/network-layout";
import { intelligenceData, type IntelligenceData, type IntelligenceView as ViewName } from "@/server/queries/intelligence";
import { getProgress } from "@/server/queries/progress";
import type { FeatureFlags } from "@/domain/progression";

export const dynamic = "force-dynamic";

const VIEWS: Record<ViewName, string> = { graph: "Graph", people: "People", companies: "Companies", deals: "Deals" };

/** The whole network, as a graph and as tables (spec 0009). */
export default async function IntelligencePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const asked = (await searchParams).view ?? "";
  const { features } = await getProgress();
  if (!features.dealFlow) return <DealFlowLocked title="Intelligence" />;

  const view: ViewName = Object.hasOwn(VIEWS, asked) ? (asked as ViewName) : "graph";
  const now = new Date();
  const data = await intelligenceData(features, now, view);
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-xl font-semibold">Intelligence</h1>
        <p className="text-sm text-muted">Everyone you know, where they work, and the deals between you.</p>
      </header>
      <nav className="flex flex-wrap gap-2" aria-label="Views">
        {(Object.keys(VIEWS) as ViewName[]).map((v) => (
          <Link
            key={v}
            href={v === "graph" ? "/intelligence" : `/intelligence?view=${v}`}
            aria-current={v === view ? "page" : undefined}
            className={`flex min-h-9 items-center rounded-full border px-4 text-sm ${v === view ? "border-foreground bg-card font-medium" : "border-border text-muted hover:text-foreground"}`}
          >
            {VIEWS[v]}
          </Link>
        ))}
      </nav>
      <Shown view={view} data={data} features={features} now={now} />
    </div>
  );
}

function Shown({ view, data, features, now }: { view: ViewName; data: IntelligenceData; features: FeatureFlags; now: Date }) {
  // Keyed by view, so one table's search and sort never carry over to the next.
  if (view === "people") return <IntelligenceTable key={view} name={view} type="person" table={peopleTable(data, features, now)} />;
  if (view === "companies") return <IntelligenceTable key={view} name={view} type="company" table={companiesTable(data, now)} />;
  if (view === "deals") return <IntelligenceTable key={view} name={view} type="deal" table={dealsTable(data)} />;

  const { network, today } = networkOf(data, now);
  if (network.nodes.length === 0) {
    return (
      <p className="card text-sm text-muted" data-testid="graph-empty">
        Your graph starts with one person. <Link href="/people/new" className="underline hover:text-foreground">Add someone</Link>, with the company they work at.
      </p>
    );
  }
  return <NetworkGraph network={layoutNetwork(network)} today={today} />;
}
