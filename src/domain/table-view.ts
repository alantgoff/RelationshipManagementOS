import type { Health } from "./enums";

/**
 * A database table as data (spec 0009 section 2): the server fills it in, and
 * searching, sorting, filtering and paging are the same for every table. Pure.
 */

export interface Cell {
  text: string;
  /** What it sorts by, when that is not its text: a day, an amount, a rank. */
  sort?: number;
  /** Several values in one cell (roles, labels), each its own filter choice. */
  values?: string[];
  href?: string;
  /** Drawn as the health badge used everywhere else. */
  health?: Health;
}

export interface Column {
  key: string;
  label: string;
  /** Shown until the owner chooses otherwise. */
  shown?: boolean;
  /** Offered under Filter. */
  filter?: boolean;
}

export interface Row {
  id: string;
  /** Only what is known: a missing cell shows a dash and sorts last. */
  cells: Record<string, Cell>;
}

export interface Table {
  columns: Column[];
  rows: Row[];
  sort: Sort;
}

export interface Sort {
  key: string;
  desc: boolean;
}

/** Column key to the values ticked. */
export type Filters = Record<string, string[]>;

const valuesOf = (c: Cell | undefined): string[] => (c ? (c.values ?? [c.text]) : []);

/** The choices a column offers, once each, in the order the column sorts. */
export function filterChoices(table: Table, key: string): string[] {
  const seen = new Map<string, number>();
  for (const r of table.rows) for (const v of valuesOf(r.cells[key])) if (!seen.has(v)) seen.set(v, r.cells[key].sort ?? 0);
  return [...seen].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}

/** Rows holding every typed word somewhere, and one of the ticked values in each filtered column. */
export function viewRows(table: Table, { query, filters, sort }: { query: string; filters: Filters; sort: Sort }): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const active = Object.entries(filters).filter(([, v]) => v.length > 0);
  const rows = table.rows.filter((r) => {
    if (!active.every(([key, ticked]) => valuesOf(r.cells[key]).some((v) => ticked.includes(v)))) return false;
    if (words.length === 0) return true;
    const text = Object.values(r.cells).map((c) => c.text.toLowerCase()).join("\n");
    return words.every((w) => text.includes(w));
  });
  const way = sort.desc ? -1 : 1;
  return rows.sort((a, b) => {
    const [x, y] = [a.cells[sort.key], b.cells[sort.key]];
    if (!x || !y) return x ? -1 : y ? 1 : 0;
    return way * (x.sort != null && y.sort != null ? x.sort - y.sort : x.text.localeCompare(y.text));
  });
}
