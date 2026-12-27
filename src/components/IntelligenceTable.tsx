"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from "react";
import { RecordPanel } from "@/components/RecordPanel";
import type { NodeType } from "@/domain/network";
import { HealthBadge } from "@/components/HealthBadge";
import { filterChoices, viewRows, type Cell, type Column, type Filters, type Sort, type Table } from "@/domain/table-view";

const PAGE_SIZES = [25, 50, 100];

/** The columns chosen for one table, kept in this browser; null until the owner chooses. */
function useChosenColumns(name: string, columns: Column[]): [ReadonlySet<string>, (keys: string[]) => void] {
  const key = `rmos.intelligence.${name}.columns`;
  const saved = useSyncExternalStore(
    (changed) => {
      window.addEventListener("storage", changed);
      return () => window.removeEventListener("storage", changed);
    },
    () => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null; // storage is blocked: the usual columns
      }
    },
    () => null,
  );
  // What was just picked, for a browser that will not store it.
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = picked ?? saved?.split(",") ?? columns.filter((c) => c.shown).map((c) => c.key);
  return [
    new Set(chosen),
    (keys) => {
      setPicked(keys);
      try {
        window.localStorage.setItem(key, keys.join(","));
      } catch {
        // Not stored; it lasts until the page is left.
      }
    },
  ];
}

/** Hung from the whole toolbar, so a menu stays on the screen wherever its button wraps to. */
const MENU = "absolute right-0 top-full z-20 mt-1 max-h-96 w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border bg-card p-3 shadow-lg focus:outline-none";
const CHOICE = "flex min-h-8 cursor-pointer items-center gap-2 text-sm";

/** A menu closes when the owner moves on to something else, or presses Escape. */
const closing = {
  onBlur: (e: FocusEvent<HTMLDetailsElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
  },
  onKeyDown: (e: KeyboardEvent<HTMLDetailsElement>) => {
    if (e.key === "Escape") e.currentTarget.open = false;
  },
};

/** One database view: search, filter, choose columns, sort and page (spec 0009 section 2). The first column always shows, and opens the record beside the table. */
export function IntelligenceTable({ name, type, table }: { name: string; type: NodeType; table: Table }) {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort>(table.sort);
  const [size, setSize] = useState(PAGE_SIZES[0]);
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState<string | null>(null);
  const [chosen, choose] = useChosenColumns(name, table.columns);

  const [first, ...others] = table.columns;
  const columns = [first, ...others.filter((c) => chosen.has(c.key))];
  const choices = useMemo(() => table.columns.filter((c) => c.filter).map((c) => ({ column: c, values: filterChoices(table, c.key) })).filter((c) => c.values.length > 0), [table]);
  const rows = useMemo(() => viewRows(table, { query, filters, sort }), [table, query, filters, sort]);
  const ticked = Object.values(filters).reduce((n, v) => n + v.length, 0);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages - 1);

  const toggleFilter = (key: string, value: string) => {
    const now = filters[key] ?? [];
    setFilters({ ...filters, [key]: now.includes(value) ? now.filter((v) => v !== value) : [...now, value] });
    setPage(0);
  };
  const toggleColumn = (key: string) => choose(others.filter((c) => (c.key === key ? !chosen.has(key) : chosen.has(c.key))).map((c) => c.key));
  const clear = () => {
    setQuery("");
    setFilters({});
    setPage(0);
  };

  return (
    <section className="grid gap-3" aria-label={name}>
      <div className="relative flex flex-wrap items-center gap-2">
        <input
          type="search"
          className="input min-w-0 flex-1 basis-48"
          placeholder="Search…"
          aria-label={`Search ${name}`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
        />
        <details name="table-menu" {...closing}>
          <summary className="btn cursor-pointer list-none">Columns</summary>
          <fieldset className={MENU} tabIndex={-1}>
            <legend className="sr-only">Columns to show</legend>
            {others.map((c) => (
              <label key={c.key} className={CHOICE}>
                <input type="checkbox" checked={chosen.has(c.key)} onChange={() => toggleColumn(c.key)} /> {c.label}
              </label>
            ))}
          </fieldset>
        </details>
        {choices.length > 0 && (
          <details name="table-menu" {...closing}>
            <summary className="btn cursor-pointer list-none">Filter{ticked > 0 && ` (${ticked})`}</summary>
            <div className={`${MENU} grid gap-3`} tabIndex={-1}>
              {choices.map(({ column, values }) => (
                <fieldset key={column.key}>
                  <legend className="label">{column.label}</legend>
                  {values.map((v) => (
                    <label key={v} className={CHOICE}>
                      <input type="checkbox" checked={filters[column.key]?.includes(v) ?? false} onChange={() => toggleFilter(column.key, v)} /> {v}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          </details>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="card text-sm text-muted" data-testid="table-empty">
          {table.rows.length === 0 ? `No ${name} yet.` : <>No {name} match. <button type="button" className="underline hover:text-foreground" onClick={clear}>Show them all</button></>}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-left text-sm" data-testid={`table-${name}`}>
            <thead>
              <tr className="border-b border-border text-muted">
                {columns.map((c) => {
                  const on = sort.key === c.key;
                  return (
                    <th key={c.key} scope="col" className="whitespace-nowrap px-4 font-medium" aria-sort={on ? (sort.desc ? "descending" : "ascending") : undefined}>
                      <button
                        type="button"
                        className={`flex min-h-11 items-center gap-1 hover:text-foreground ${on ? "text-foreground" : ""}`}
                        onClick={() => {
                          setSort({ key: c.key, desc: on && !sort.desc });
                          setPage(0);
                        }}
                      >
                        {c.label} <span aria-hidden className={on ? "" : "opacity-40"}>{on ? (sort.desc ? "↓" : "↑") : "↕"}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.slice(at * size, (at + 1) * size).map((r) => (
                <tr key={r.id} className="hover:bg-background" data-testid="table-row">
                  {columns.map((c, i) => (
                    <td key={c.key} className={`max-w-72 truncate whitespace-nowrap px-4 py-3 ${i === 0 ? "font-medium" : "text-muted"}`} title={r.cells[c.key]?.text}>
                      {i === 0 ? (
                        <button type="button" className="hover:underline" onClick={() => setOpened(`${type}:${r.id}`)}>{r.cells[c.key]?.text}</button>
                      ) : (
                        <CellView cell={r.cells[c.key]} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
          <label className="flex items-center gap-2">
            Show
            <select
              className="input w-auto"
              value={size}
              onChange={(e) => {
                setSize(Number(e.target.value));
                setPage(0);
              }}
            >
              {PAGE_SIZES.map((n) => <option key={n}>{n}</option>)}
            </select>
            <span>of {rows.length}</span>
          </label>
          <div className="flex items-center gap-2">
            <span data-testid="table-page">Page {at + 1} of {pages}</span>
            <button type="button" className="btn" aria-label="Previous page" disabled={at === 0} onClick={() => setPage(at - 1)}>‹</button>
            <button type="button" className="btn" aria-label="Next page" disabled={at === pages - 1} onClick={() => setPage(at + 1)}>›</button>
          </div>
        </div>
      )}

      {opened && <RecordPanel id={opened} onChoose={setOpened} onClose={() => setOpened(null)} />}
    </section>
  );
}

function CellView({ cell }: { cell: Cell | undefined }) {
  if (!cell) return <span aria-label="Not known">–</span>;
  if (cell.health) return <HealthBadge health={cell.health} />;
  if (cell.href) return <Link href={cell.href} className="hover:text-foreground hover:underline">{cell.text}</Link>;
  return cell.text;
}
