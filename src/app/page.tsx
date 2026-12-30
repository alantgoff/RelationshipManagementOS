import Link from "next/link";
import { CaptureBox } from "@/components/CaptureBox";
import { DealMoves } from "@/components/DealControls";
import { HealthBadge } from "@/components/HealthBadge";
import { LogInteractionDialog } from "@/components/LogInteractionDialog";
import { askMoveOffer, dealMoveOffer, type LoadedDeal } from "@/components/NextStepCard";
import { ProgressCard } from "@/components/ProgressCard";
import { askHref } from "@/components/deal-display";
import { FollowUpCheckbox, ReminderControls } from "@/components/QuickControls";
import { RoleChips } from "@/components/RoleChips";
import { LIST_OPENS_WITH, ShowAll } from "@/components/ShowAll";
import { ROLES, ROLE_LABELS, ROLE_ORDER, type Role } from "@/domain/enums";
import { captureHint } from "@/domain/language/hints";
import type { NextStep } from "@/domain/next-steps";
import type { FeatureFlags } from "@/domain/progression";
import { daysAgo, relativeDue } from "@/lib/format";
import { dealStagesOf } from "@/server/queries/companies";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import type { PersonRow } from "@/server/queries/people";
import { getProgress, progressCardProps } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ role?: string; all?: string }> }) {
  const { role, all } = await searchParams;
  const progress = await getProgress();
  const f = progress.features;
  const roleFilter = f.roles && (ROLES as readonly string[]).includes(role ?? "") ? (role as Role) : undefined;
  const d = await getDashboard(roleFilter);
  const card = progressCardProps(progress);
  // Who needs you, ranked by the next-step model (spec 0004); the agent lists the same rows.
  // The list is sized to the owner's week and the rest can wait (spec 0005); a role filter shows everyone.
  const { rows, steps, later, laterLabel, note } = await thisWeek(d, f, new Date(), { fold: !roleFilter });
  // "Move Acme to Met" moves a deal only from the stage it is at as this page loads, so a row that offers it needs that stage.
  const moves = f.dealFlow ? [...rows, ...later].flatMap((p) => steps.get(p.id)?.[0] ?? []).filter((s) => s.dealStageTo) : [];
  const dealStages = await dealStagesOf(moves.flatMap((s) => s.companyId ?? []));
  const listed = (people: PersonRow[]) => (all === "1" ? people : people.slice(0, LIST_OPENS_WITH)).map(row);
  const showAll = (people: PersonRow[]) => all !== "1" && <ShowAll total={people.length} href={roleFilter ? `/?role=${roleFilter}&all=1` : "/?all=1"} />;
  const row = (p: PersonRow) => {
    const step = steps.get(p.id)?.[0];
    const stage = step?.companyId ? dealStages.get(step.companyId) : null;
    return <AttentionRow key={p.id} person={p} step={step} features={f} timeZone={d.timeZone} deal={step?.companyId && stage ? { companyId: step.companyId, stage } : null} />;
  };
  // Controls follow the level; data always shows (spec 0003): promises the agent saved appear before the tools unlock.
  const showFollowUps = f.followUps || d.followUps.length > 0;
  const showReminders = f.reminders || d.reminders.length > 0;

  return (
    <div className="grid gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">This week</h1>
          <p className="text-sm text-muted">
            {note ?? (rows.length === 0 ? "Nobody needs you right now." : `${rows.length} ${rows.length === 1 ? "person needs" : "people need"} you this week.`)}
          </p>
        </div>
        <Link href="/people/new" className="btn btn-primary">+ New person</Link>
      </header>

      <CaptureBox label="What happened?" hint={captureHint(f)} />

      {card && <ProgressCard {...card} />}

      {d.totals.people === 0 && (
        <section className="card grid gap-2" aria-labelledby="welcome" data-testid="welcome">
          <h2 id="welcome" className="text-base font-semibold">Start with your network</h2>
          <ol className="grid gap-1 text-sm text-muted list-decimal pl-5">
            <li>Add a founder, an investor or an operator you need to stay close to, with their company and how often you&apos;d like to be in touch.</li>
            <li>When you talk, log it on their page.</li>
            <li>This page tells you who needs you this week.</li>
          </ol>
          <div><Link href="/people/new" className="btn btn-primary">Add your first person</Link></div>
        </section>
      )}

      {f.roles && (
        <nav className="flex flex-wrap gap-1" aria-label="Filter by role">
          <Link href="/" className={`btn py-1 min-h-8 ${!roleFilter ? "btn-primary" : ""}`}>All</Link>
          {ROLE_ORDER.map((r) => (
            <Link key={r} href={`/?role=${r}`} className={`btn py-1 min-h-8 ${roleFilter === r ? "btn-primary" : ""}`}>
              {ROLE_LABELS[r]}
            </Link>
          ))}
        </nav>
      )}

      <DealMoves>
        <section className="card p-0 overflow-hidden" aria-labelledby="attention">
          <h2 id="attention" className="px-4 py-3 text-sm font-semibold border-b border-border">Reach out</h2>
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">
              {f.dealFlow ? "Everyone is warm, and no deal is waiting on you." : "Everyone you're keeping in touch with is warm."}
            </p>
          ) : (
            <ul className="divide-y divide-border" data-testid="attention-list">
              {listed(rows)}
            </ul>
          )}
          {showAll(rows)}
          {later.length > 0 && (
            <details className="border-t border-border" data-testid="can-wait">
              <summary className="cursor-pointer px-4 py-3 text-sm text-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
                {laterLabel}
              </summary>
              <ul className="divide-y divide-border border-t border-border">
                {listed(later)}
              </ul>
              {showAll(later)}
            </details>
          )}
        </section>
      </DealMoves>

      {(showFollowUps || showReminders) && (
      <div className={`grid gap-6 ${showFollowUps && showReminders ? "md:grid-cols-2" : ""}`}>
        {showFollowUps && (
        <section className="card" aria-labelledby="followups">
          <h2 id="followups" className="text-sm font-semibold mb-3">Open follow-ups</h2>
          {d.followUps.length === 0 ? (
            <p className="text-sm text-muted">Nothing due this week.</p>
          ) : (
            <ul className="grid gap-2" data-testid="followup-list">
              {d.followUps.map((fu) => (
                <li key={fu.id} className="flex items-start justify-between gap-2">
                  <FollowUpCheckbox id={fu.id} done={false} label={fu.description} readOnly={!f.followUps} />
                  <span className="shrink-0 text-xs text-muted text-right">
                    <Link href={`/people/${fu.personId}`} className="hover:underline">{fu.personName}</Link>
                    <br />
                    <span className={fu.overdue ? "text-red-700" : ""}>{relativeDue(fu.dueAt, undefined, d.timeZone)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        )}
        {showReminders && (
        <section className="card" aria-labelledby="reminders">
          <h2 id="reminders" className="text-sm font-semibold mb-3">Reminders</h2>
          {d.reminders.length === 0 ? (
            <p className="text-sm text-muted">No reminders this week.</p>
          ) : (
            <ul className="grid gap-2">
              {d.reminders.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    <Link href={`/people/${r.personId}`} className="font-medium hover:underline">{r.personName}</Link>
                    <span className="text-muted"> · {r.reason} · </span>
                    <span className={r.overdue ? "text-red-700" : "text-muted"}>{relativeDue(r.dueAt, undefined, d.timeZone)}</span>
                  </span>
                  <ReminderControls id={r.id} readOnly={!f.reminders} />
                </li>
              ))}
            </ul>
          )}
        </section>
        )}
      </div>
      )}
    </div>
  );
}

interface AttentionRowProps {
  person: PersonRow;
  step: NextStep | undefined;
  features: FeatureFlags;
  /** The owner's timezone: days since the last conversation are counted on their calendar. */
  timeZone: string;
  /** The deal the step is about, at the stage this page loaded; null when it is about none. */
  deal: LoadedDeal | null;
}

/** Someone who needs the owner: the same row, with its Log button, in the list and among those who can wait. */
function AttentionRow({ person: p, step, features: f, timeZone, deal }: AttentionRowProps) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="attention-row">
      {/* The words keep a width of their own, so on a phone two buttons go below them and one stays beside them. */}
      <div className="min-w-0 flex-1 basis-44">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/people/${p.id}`} className="font-medium hover:underline">{p.fullName}</Link>
          <StepCompany step={step} worksAt={p.companyId} />
          <HealthBadge health={p.health} />
          <span className="text-xs text-muted">
            {daysAgo(p.lastInteractionAt, timeZone)}{p.cadenceDays ? ` · every ${p.cadenceDays}d` : ""}
          </span>
        </div>
        <NextStepLine step={step} />
        {/* What the log has taught about the two of them (spec 0005), when that is why they are here. */}
        {step?.learnedNote && <p className="mt-1 text-xs text-muted" data-testid="row-why">{step.learnedNote}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          {f.roles && <RoleChips roles={p.roles} />}
          {p.lastSummary && <span className="truncate">Last: {p.lastSummary}</span>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {step && (dealMoveOffer(step, f, deal) ?? askMoveOffer(step, f, p.fullName))}
        <LogInteractionDialog personId={p.id} personName={p.fullName} features={f} label="Log" className="btn btn-primary" />
      </div>
    </li>
  );
}

/**
 * The company a row's step is about (spec 0007), beside the person: where a
 * founder works, the deal someone sent, or the company they might help. Nothing
 * for a step about no company.
 */
function StepCompany({ step, worksAt }: { step: NextStep | undefined; worksAt: string | null }) {
  if (!step?.companyId || !step.company) return null;
  return (
    <span className="text-sm text-muted" data-testid="row-company">
      {step.kind === "source_loop" ? "sent you " : step.companyId === worksAt ? "at " : "for "}
      <Link href={step.askId ? askHref(step.companyId, step.askId) : `/companies/${step.companyId}`} className="text-foreground hover:underline">{step.company}</Link>
    </span>
  );
}

/** The decision model's next step for a row (spec 0004), when it says more than "Reach out". */
function NextStepLine({ step }: { step: NextStep | undefined }) {
  if (!step || step.generic || step.kind === "all_good" || step.kind === "set_cadence") return null;
  return (
    <p className="mt-1 text-sm" data-testid="row-next-step">
      <span className="text-muted">Next: </span>
      {step.title}
    </p>
  );
}
