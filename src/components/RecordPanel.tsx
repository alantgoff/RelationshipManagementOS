"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { HealthBadge } from "@/components/HealthBadge";
import type { NodeType } from "@/domain/network";
import type { Activity, RecordView } from "@/domain/record";
import type { Cell } from "@/domain/table-view";
import { readRecord } from "@/server/actions/intelligence";

/** How much of the window's right side the panel takes from the sm breakpoint up; a phone gives it all. Matches `sm:w-[34rem]`. */
export const PANEL_WIDTH = 544;
export const DOT: Record<NodeType, string> = { person: "bg-graph-person", company: "bg-graph-company", deal: "bg-graph-deal" };

const TABS = { profile: "Profile", activity: "Activity", people: "People" } as const;
type Tab = keyof typeof TABS;

const ICON: Record<NodeType | Activity["kind"], string> = {
  person: "M8 8a3 3 0 100-6 3 3 0 000 6zM2.5 14a5.5 5.5 0 0111 0",
  company: "M3 14V2h7v12M10 6h3v8M1.5 14h13M5.5 5h2M5.5 8h2M5.5 11h2",
  deal: "M2 5h12v8.5H2zM5.5 5V2.5h5V5M2 9h12",
  talk: "M2 3h12v8H7l-3 2.5V11H2z",
  intro: "M5 7.5a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4zM11 7.5a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4zM1.5 13a3.5 3.5 0 017 0M9.5 10a3.5 3.5 0 015 3",
  stage: "M3 14V2.5h9L10 6l2 3.5H3",
  ask: "M8 14A6 6 0 108 2a6 6 0 000 12zM8 10.5A2.5 2.5 0 108 5.5a2.5 2.5 0 000 5z",
};

function Icon({ name }: { name: keyof typeof ICON }) {
  return <svg viewBox="0 0 16 16" className="size-4 fill-none stroke-current" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={ICON[name]} /></svg>;
}

/**
 * One person, company or deal beside the graph or a table (spec 0009 section
 * 3): its facts, what is written about it, and its history. `id` is the node
 * to show; a link to another one asks for it through `onChoose`.
 */
export function RecordPanel({ id, onChoose, onClose }: { id: string; onChoose: (id: string) => void; onClose: () => void }) {
  const [loaded, setLoaded] = useState<{ id: string; record: RecordView | null; failed?: boolean } | null>(null);
  const [tab, setTab] = useState<Tab>("profile");
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    let current = true;
    readRecord(id).then(
      (record) => current && setLoaded({ id, record }),
      () => current && setLoaded({ id, record: null, failed: true }),
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);

  // Reading starts at the top of each record.
  // Closing gives focus back to whatever opened the panel.
  useEffect(() => {
    const from = document.activeElement;
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, []);

  // Each record is read from its top, with focus in the panel: the link that led here is gone, and Escape must still close.
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollTo({ top: 0 });
  }, [id]);

  const ready = loaded?.id === id;
  const record = ready ? loaded.record : null;
  // A person has no People tab; coming from a company's, their profile shows.
  const shown: Tab = tab === "people" && !record?.people ? "profile" : tab;

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={record?.title ?? "Details"}
      aria-busy={!ready}
      data-testid="record-panel"
      className="fixed inset-y-0 right-0 z-40 w-full overflow-y-auto border-l border-border bg-card shadow-2xl focus:outline-none sm:w-[34rem]"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-card px-4 py-2">
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {record && (
          <div className="flex gap-2">
            {record.editHref && <Link href={record.editHref} className="btn">Edit</Link>}
            <Link href={record.href} className="btn">Open full page</Link>
          </div>
        )}
      </div>

      {!ready && <p className="p-6 text-sm text-muted">Opening…</p>}
      {ready && !record && (
        <div className="grid justify-items-start gap-3 p-6 text-sm text-muted">
          <p>{loaded.failed ? "This could not be opened." : "This is no longer here."}</p>
          {loaded.failed && <button type="button" className="btn" onClick={() => setAttempt(attempt + 1)}>Try again</button>}
        </div>
      )}
      {record && (
        <div className="grid gap-5 p-4 sm:p-6">
          <header className="flex items-center gap-3">
            <span className={`flex size-11 shrink-0 items-center justify-center rounded-full border-2 bg-background ${{ person: "border-graph-person", company: "border-graph-company", deal: "border-graph-deal" }[record.type]}`}><Icon name={record.type} /></span>
            <div className="min-w-0">
              <h2 className="break-words text-lg font-semibold">{record.title}</h2>
              {record.subtitle && <p className="break-words text-sm text-muted">{record.subtitle}</p>}
            </div>
          </header>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
            {(Object.keys(TABS) as Tab[]).filter((t) => t !== "people" || record.people).map((t) => (
              <button key={t} type="button" aria-pressed={t === shown} className={`min-h-9 rounded-full border px-4 text-sm ${t === shown ? "border-foreground font-medium" : "border-transparent text-muted hover:text-foreground"}`} onClick={() => setTab(t)}>
                {TABS[t]}
              </button>
            ))}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-4 border-b border-border pb-5 text-sm sm:grid-cols-3" data-testid="record-fields">
            {record.fields.map((f) => (
              <div key={f.label} className={`min-w-0 ${isWide(f.cell.text) ? "col-span-2" : ""}`}>
                <dt className="text-xs text-muted">{f.label}</dt>
                <dd className="mt-1 break-words"><FieldValue cell={f.cell} /></dd>
              </div>
            ))}
          </dl>

          {shown === "profile" && <Profile record={record} onChoose={onChoose} />}
          {shown === "activity" && <History activity={record.activity} />}
          {shown === "people" && <People people={record.people ?? []} onChoose={onChoose} />}
        </div>
      )}
    </aside>
  );
}

/** Too long for one column: a sentence, or a word such as an email address that would break mid-way. */
const isWide = (text: string) => text.length > 40 || /\S{21}/.test(text);

function FieldValue({ cell }: { cell: Cell }): ReactNode {
  if (cell.health) return <HealthBadge health={cell.health} />;
  if (!cell.href) return cell.text;
  const className = "underline decoration-border underline-offset-4 hover:decoration-foreground";
  if (cell.href.startsWith("/")) return <Link href={cell.href} className={className}>{cell.text}</Link>;
  return <a href={cell.href} className={className} {...(cell.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>{cell.text}</a>;
}

function Profile({ record, onChoose }: { record: RecordView; onChoose: (id: string) => void }) {
  return (
    <div className="grid gap-5 text-sm" data-testid="record-profile">
      {record.sections.map((s) => (
        <section key={s.title} className="grid gap-2">
          <h3 className="text-base font-semibold">{s.title}</h3>
          {s.items.map((text, i) => <p key={i} className="whitespace-pre-wrap break-words">{text}</p>)}
        </section>
      ))}
      {record.sections.length === 0 && (
        <p className="text-muted">
          No notes yet.{record.editHref && <> <Link href={record.editHref} className="underline hover:text-foreground">Add some</Link></>}
        </p>
      )}
      {record.links.length > 0 && (
        <section className="grid gap-3">
          <h3 className="text-base font-semibold">Connections</h3>
          {record.links.map((g) => (
            <div key={g.label}>
              <h4 className="text-xs text-muted">{g.label}</h4>
              <ul>
                {g.to.map((n) => (
                  <li key={n.id}>
                    <button type="button" className="flex min-h-9 w-full items-center gap-2 text-left hover:underline" onClick={() => onChoose(n.id)}>
                      <span className={`size-2.5 shrink-0 rounded-full ${DOT[n.type]}`} aria-hidden /> <span className="min-w-0 break-words">{n.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function History({ activity }: { activity: Activity[] }) {
  if (activity.length === 0) return <p className="text-sm text-muted">Nothing has happened here yet.</p>;
  return (
    <ol className="grid text-sm" data-testid="record-activity">
      {activity.map((a) => (
        <li key={a.key} className="group grid grid-cols-[2rem_1fr] gap-3" data-testid="activity-item">
          <span className="flex flex-col items-center">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background text-muted"><Icon name={a.kind} /></span>
            <span className="my-1 w-px flex-1 bg-border group-last:hidden" aria-hidden />
          </span>
          <div className="grid min-w-0 content-start gap-1 pb-6 pt-1">
            <p className="break-words font-medium">{a.title}</p>
            {a.lines.map((line, i) => <p key={i} className="whitespace-pre-wrap break-words text-muted">{line}</p>)}
            <p className="text-xs text-muted">{a.meta}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function People({ people, onChoose }: { people: NonNullable<RecordView["people"]>; onChoose: (id: string) => void }) {
  if (people.length === 0) return <p className="text-sm text-muted">You don&apos;t know anyone here yet.</p>;
  return (
    <ul className="divide-y divide-border text-sm" data-testid="record-people">
      {people.map((p) => (
        <li key={p.id}>
          <button type="button" className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-left hover:bg-background" onClick={() => onChoose(p.id)}>
            <span className="min-w-0"><span className="block break-words font-medium">{p.name}</span><span className="block text-xs text-muted">{p.detail}</span></span>
            <span className="text-xs text-muted">{p.spoke}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
