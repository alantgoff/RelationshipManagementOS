import Link from "next/link";
import type { ReactNode } from "react";
import { AddAsk } from "@/components/AskControls";
import { askHref, candidateStanding, roundAndSector } from "@/components/deal-display";
import { HealthBadge } from "@/components/HealthBadge";
import { ago, plural } from "@/domain/phrases";
import { levelInfo, LEVELS } from "@/domain/progression";
import { portfolioBoard, QUIET_FOUNDER_DAYS, type AskView, type HelpGiven, type PortfolioCompany, type PortfolioContact } from "@/server/queries/asks";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

/** The companies the owner has backed: who to speak to, what they need, and the help given (spec 0008 section 4). */
export default async function PortfolioPage() {
  const { features: f } = await getProgress();
  const { companies, quiet, help } = await portfolioBoard(new Date());

  // Data always shows (spec 0003): what is on file is listed below its level, without the controls.
  if (!f.portfolio) {
    return (
      <div className="grid gap-6">
        <PortfolioLocked />
        {companies.length > 0 && <CompanyList companies={companies} controls={false} />}
      </div>
    );
  }

  const open = companies.reduce((n, c) => n + c.asks.length, 0);
  const everHelped = [help.current, help.previous].some((h) => h.intros + h.answered + h.helped > 0);
  return (
    <div className="grid gap-6">
      <header>
        <h1 className="text-xl font-semibold">Portfolio</h1>
        <p className="text-sm text-muted">
          {companies.length === 0
            ? "The companies you've backed, what they need, and who you know that can help."
            : `${companies.length} ${companies.length === 1 ? "company" : "companies"} backed, ${open === 0 ? "nothing asked for right now" : `${plural(open, "ask")} open`}.`}
        </p>
      </header>

      {companies.length === 0 ? (
        <section className="card grid gap-3" aria-labelledby="first-portfolio" data-testid="portfolio-empty">
          <h2 id="first-portfolio" className="text-base font-semibold">No portfolio companies yet</h2>
          <p className="text-sm text-muted">A deal you move to Invested lands here. For one you backed before you started here, add the company and choose Portfolio.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/companies/new" className="btn btn-primary">Add a portfolio company</Link>
            <Link href="/deals" className="text-sm text-muted underline hover:text-foreground">Go to your deals</Link>
          </div>
        </section>
      ) : (
        <section className="card grid gap-1" aria-labelledby="quiet-founders" data-testid="quiet-founders">
          <h2 id="quiet-founders" className="text-sm font-semibold">Founders you haven&apos;t spoken to in {QUIET_FOUNDER_DAYS} days</h2>
          {quiet.length === 0 ? (
            <p className="text-sm text-muted">
              {companies.some((c) => c.contacts.some((p) => p.founder)) ? "None. You've spoken to all of them more recently than that." : "No founders on file yet. Add them below, and this says who has gone quiet."}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {quiet.map((p) => (
                <li key={p.id} data-testid="quiet-founder">
                  <Link href={`/people/${p.id}`} className="font-medium hover:underline wrap-anywhere">{p.name}</Link>{" "}
                  <span className="text-xs text-muted">{p.company} · {p.daysQuiet == null ? "nothing logged yet" : ago(p.daysQuiet)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(companies.length > 0 || everHelped) && (
        <section className="card grid gap-3" aria-labelledby="help-given" data-testid="help-given">
          <h2 id="help-given" className="text-sm font-semibold">Help given</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Quarter help={help.current} label="This quarter" />
            <Quarter help={help.previous} label="Last quarter" />
          </div>
        </section>
      )}

      {companies.length > 0 && <CompanyList companies={companies} controls />}
    </div>
  );
}

function Quarter({ help: h, label }: { help: HelpGiven; label: string }) {
  const counts: [number, string][] = [
    [h.intros, h.intros === 1 ? "intro made" : "intros made"],
    [h.answered, h.answered === 1 ? "ask answered" : "asks answered"],
    [h.helped, h.helped === 1 ? "person who helped" : "people who helped"],
  ];
  return (
    <div data-testid="help-quarter">
      <p className="text-xs text-muted">{label} · {h.quarter}</p>
      <p className="text-sm">
        {counts.map(([n, words], i) => (
          <span key={words}>{i > 0 && <span className="text-muted"> · </span>}<span className="font-semibold">{n}</span> {words}</span>
        ))}
      </p>
    </div>
  );
}

function CompanyList({ companies, controls }: { companies: PortfolioCompany[]; controls: boolean }) {
  return (
    <ul className="grid gap-4 md:grid-cols-2" data-testid="portfolio-list">
      {companies.map((c) => (
        <li key={c.id} className="card grid content-start gap-3" data-testid="portfolio-company">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h2 className="font-semibold"><Link href={`/companies/${c.id}`} className="hover:underline">{c.name}</Link></h2>
            <span className="text-xs text-muted">{roundAndSector(c)}</span>
          </div>
          {c.contacts.length === 0 ? (
            <p className="text-sm text-muted">Nobody here yet. <Link href={`/companies/${c.id}/people/new`} className="underline hover:text-foreground">Add the founder</Link></p>
          ) : (
            <ul className="grid gap-1">
              {c.contacts.map((p) => <Contact key={p.id} contact={p} />)}
            </ul>
          )}
          {c.asks.length > 0 && (
            <ul className="grid gap-2 border-t border-border pt-3">
              {c.asks.map((a) => <AskLine key={a.id} ask={a} controls={controls} />)}
            </ul>
          )}
          {controls && <AddAsk companyId={c.id} company={c.name} />}
        </li>
      ))}
    </ul>
  );
}

function Contact({ contact: p }: { contact: PortfolioContact }) {
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <Link href={`/people/${p.id}`} className="font-medium hover:underline wrap-anywhere">{p.name}</Link>
      <HealthBadge health={p.health} />
      <span className="text-xs text-muted">{p.daysQuiet == null ? "nothing logged yet" : `last spoke ${ago(p.daysQuiet)}`}</span>
    </li>
  );
}

function AskLine({ ask: a, controls }: { ask: AskView; controls: boolean }) {
  const href = askHref(a.companyId, a.id);
  const live = a.candidates.filter((c) => c.state !== "no_fit");
  let who: ReactNode = null;
  if (live.length > 0) {
    who = live.map((c, i) => (
      <span key={c.id}>
        {i > 0 && " · "}
        <Link href={`/people/${c.personId}`} className="text-foreground hover:underline wrap-anywhere">{c.name}</Link>, {candidateStanding(c.state, c.daysAtState).toLowerCase()}
      </span>
    ));
  } else if (controls) {
    who = <Link href={href} className="underline hover:text-foreground">See who might help</Link>;
  }
  return (
    <li className="grid gap-0.5 text-sm" data-testid="portfolio-ask">
      <p>
        <Link href={href} className="font-medium hover:underline">{a.title}</Link> <span className="text-xs text-muted">taken on {ago(a.daysOpen)}</span>
      </p>
      {who && <p className="text-xs text-muted">{who}</p>}
    </li>
  );
}

function PortfolioLocked() {
  const at = levelInfo(LEVELS.find((l) => l.unlocks.includes("portfolio"))?.number ?? 1);
  return (
    <div className="card grid gap-2 max-w-xl" data-testid="portfolio-locked">
      <h1 className="text-xl font-semibold">Portfolio unlocks at level {at.number}</h1>
      <p className="text-sm text-muted">
        What your companies need, and who you know that can help, arrives with &ldquo;{at.name}&rdquo;. Your progress is on{" "}
        <Link href="/" className="underline">This week</Link>, or turn on every feature in <Link href="/settings" className="underline">Settings</Link>.
      </p>
    </div>
  );
}
