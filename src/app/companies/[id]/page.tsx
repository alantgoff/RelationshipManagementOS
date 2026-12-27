import Link from "next/link";
import { notFound } from "next/navigation";
import { AsksSection } from "@/components/AsksSection";
import { DealCard } from "@/components/DealCard";
import { CompanyArchiveButton } from "@/components/DealControls";
import { daysSince, lastSpoke, ownerDay, roundAndSector } from "@/components/deal-display";
import { HealthBadge } from "@/components/HealthBadge";
import { LogInteractionDialog } from "@/components/LogInteractionDialog";
import { RoleChips } from "@/components/RoleChips";
import { COMPANY_KIND_LABELS, INTERACTION_TYPE_LABELS } from "@/domain/enums";
import { safeTimeZone } from "@/lib/time";
import { companyAsks } from "@/server/queries/asks";
import { getCompany } from "@/server/queries/companies";
import { listPeopleForPicker } from "@/server/queries/people";
import { getProgress } from "@/server/queries/progress";
import { getSettings } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

/** A link out to the company's site, whether or not the owner typed the scheme. */
const siteHref = (domain: string) => (/^https?:\/\//i.test(domain) ? domain : `https://${domain}`);

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { features: f } = await getProgress();
  const now = new Date();
  const [detail, asks, picker, settings] = await Promise.all([getCompany(id, f, now), companyAsks(id, now), listPeopleForPicker(), getSettings()]);
  if (!detail) notFound();
  const { company: c, people, timeline } = detail;
  // Whoever sent a deal is never someone at the company itself (spec 0007 section 2), so they are not offered.
  const atCompany = new Set(people.map((p) => p.id));
  const outsiders = picker.filter((p) => !atCompany.has(p.id));
  const tz = safeTimeZone(settings.timezone);
  const archived = c.archivedAt != null;
  // Controls follow the guided ramp; data always shows (spec 0003). An archived company is a record to read.
  const controls = f.dealFlow && !archived;
  const facts = [COMPANY_KIND_LABELS[c.kind], roundAndSector(c), c.location].filter(Boolean).join(" · ");
  const here = people.filter((p) => p.archivedAt == null);

  // Once a deal is behind the owner, what the company needs comes first. Not on the day it closes, nor while a new
  // round is worked: the deal is the matter at hand, and its card stays where it is under the picker that moved it.
  const daysAtStage = c.dealStageSince ? daysSince(c.dealStageSince, now, tz) : null;
  const asksFirst = c.kind === "portfolio" && (c.dealStage == null || (c.dealStage === "won" && daysAtStage !== 0));
  const dealCard = (
    <DealCard
      key="deal"
      detail={detail}
      controls={controls}
      people={outsiders}
      daysAtStage={daysAtStage}
    />
  );
  const asksSection = (
    <AsksSection
      key="asks"
      company={c}
      open={asks.open}
      closed={asks.closed}
      controls={f.portfolio && !archived && (c.kind === "startup" || c.kind === "portfolio")}
      people={outsiders}
      timeZone={tz}
    />
  );

  return (
    // A long name wraps wherever it is written, so the page never scrolls sideways; a button keeps its words whole.
    <div className="grid gap-6 wrap-anywhere [&_.btn]:wrap-break-word">
      <header className="card grid gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold">{c.name}</h1>
            <p className="text-sm text-muted" data-testid="company-facts">{facts}</p>
            {c.domain && (
              <p className="mt-1 truncate text-sm">
                <a className="hover:underline" href={siteHref(c.domain)} target="_blank" rel="noreferrer">{c.domain}</a>
              </p>
            )}
            {archived && <p className="mt-2 text-xs text-muted" data-testid="company-archived">Archived: hidden from Deals and Companies. The people here stay linked.</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {controls && <Link href={`/companies/${c.id}/edit`} className="btn">Edit</Link>}
            {(f.dealFlow || archived) && <CompanyArchiveButton companyId={c.id} archived={archived} />}
          </div>
        </div>
        {c.notes && <p className="whitespace-pre-wrap text-sm border-t border-border pt-3">{c.notes}</p>}
      </header>

      {asksFirst ? [asksSection, dealCard] : [dealCard, asksSection]}

      <div className="grid gap-6 md:grid-cols-[2fr_1fr]">
        <section aria-labelledby="timeline" className="grid content-start gap-3">
          <h2 id="timeline" className="text-sm font-semibold">Timeline</h2>
          {timeline.length === 0 && (
            <p className="card text-sm text-muted">
              {here.length === 0 ? "No conversations yet. Add who you're talking to, then log the first one." : "No conversations with anyone here yet. Log the first one."}
            </p>
          )}
          <ol className="grid gap-3" data-testid="company-timeline">
            {timeline.map((i) => (
              <li key={i.id} className="card grid gap-1" data-testid="timeline-item">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs text-muted">
                    <span className="font-medium uppercase tracking-wide">{INTERACTION_TYPE_LABELS[i.type]}</span>
                    {" with "}
                    <Link href={`/people/${i.personId}`} className="text-foreground hover:underline">{i.personName}</Link>
                  </span>
                  <time className="text-xs text-muted" dateTime={i.occurredAt.toISOString()}>{ownerDay(i.occurredAt, tz)}</time>
                </div>
                <p className="font-medium">{i.summary}</p>
                {i.notes && <p className="whitespace-pre-wrap text-sm">{i.notes}</p>}
              </li>
            ))}
          </ol>
        </section>

        {/* On a phone the people come first: who you know here, then what was said. */}
        <aside className="order-first grid content-start gap-6 md:order-none">
          <section className="card grid gap-3" aria-labelledby="people-here">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="people-here" className="text-sm font-semibold">People ({here.length})</h2>
              {!archived && <Link href={`/companies/${c.id}/people/new`} className="btn py-1 min-h-8">+ Add person</Link>}
            </div>
            {people.length === 0 ? (
              <p className="text-sm text-muted">Nobody here yet.</p>
            ) : (
              <ul className="grid gap-3" data-testid="company-people">
                {people.map((p) => (
                  <li key={p.id} className={`flex items-start justify-between gap-2 ${p.archivedAt ? "opacity-60" : ""}`} data-testid="company-person">
                    <div className="min-w-0 flex-1 grid gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/people/${p.id}`} className="font-medium hover:underline">{p.fullName}</Link>
                        <HealthBadge health={p.health} />
                      </div>
                      <p className="text-xs text-muted">
                        {[p.title, p.archivedAt ? "archived" : null, lastSpoke(p.lastSpokeAt, now, tz)].filter(Boolean).join(" · ")}
                      </p>
                      {f.roles && <RoleChips roles={p.roles} />}
                    </div>
                    {!p.archivedAt && <LogInteractionDialog personId={p.id} personName={p.fullName} people={picker} features={f} label="Log" className="btn shrink-0 py-1 min-h-8" />}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
