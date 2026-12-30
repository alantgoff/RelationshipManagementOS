import { keysOf, ROLES, type Role } from "./enums";

/** Person fields a CSV column can map to. */
export const CSV_TARGET_LABELS = {
  fullName: "Full name",
  preferredName: "Preferred name",
  email: "Email",
  phone: "Phone",
  company: "Company",
  title: "Title",
  location: "Location",
  howWeMet: "How we met",
  notes: "Notes",
  roles: "Roles",
  tags: "Tags",
  cadenceDays: "Cadence (days)",
};
export type CsvTarget = keyof typeof CSV_TARGET_LABELS;
export const CSV_TARGETS = keysOf(CSV_TARGET_LABELS);

/** header -> target, or null to skip the column */
export type ColumnMapping = Record<string, CsvTarget | null>;

/** Every field is the cell's text, but for the three that are read into something else. */
export interface ImportedPerson extends Partial<Record<Exclude<CsvTarget, "roles" | "tags" | "cadenceDays">, string>> {
  fullName: string;
  roles: Role[];
  tags: string[];
  cadenceDays?: number;
}

export interface RowIssue {
  row: number;
  message: string;
}

/** Other headers a field goes by; its own name needs no entry. */
const HEADER_ALIASES: Record<string, CsvTarget> = {
  name: "fullName",
  "full name": "fullName",
  "first name": "fullName",
  preferred: "preferredName",
  nickname: "preferredName",
  "e-mail": "email",
  mobile: "phone",
  organisation: "company",
  organization: "company",
  firm: "company",
  role: "roles",
  city: "location",
  "how we met": "howWeMet",
  cadence: "cadenceDays",
  "cadence days": "cadenceDays",
};

/** Best-effort automatic column mapping from header names. */
export function suggestMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const used = new Set<CsvTarget>();
  for (const h of headers) {
    const key = h.trim().toLowerCase();
    const target = HEADER_ALIASES[key] ?? CSV_TARGETS.find((t) => t.toLowerCase() === key);
    mapping[h] = target && !used.has(target) ? target : null;
    if (target) used.add(target);
  }
  return mapping;
}

function splitList(value: string): string[] {
  return value
    .split(/[;,|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeRole(raw: string): Role | null {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, Role> = {
    lp: "prospective_lp",
    coinvestor: "co_investor",
    dealsource: "deal_source",
    // The labels the app shows for these two (spec 0007), so a file written from the screen reads back.
    investor: "co_investor",
    advisor: "mentor",
  };
  const named = aliases[key] ?? key;
  return ROLES.find((r) => r === named) ?? null;
}

/** A cell as it was typed: an export leads text a spreadsheet would run as a formula with an apostrophe. */
const plainCell = (raw: string): string => raw.trim().replace(/^'(?=[=+\-@])/, "");

/** Apply a column mapping to parsed rows. Rows without a name are reported, not imported. */
export function mapRows(
  rows: Record<string, string>[],
  mapping: ColumnMapping,
): { people: ImportedPerson[]; issues: RowIssue[] } {
  const people: ImportedPerson[] = [];
  const issues: RowIssue[] = [];
  rows.forEach((row, i) => {
    const p: ImportedPerson = { fullName: "", roles: [], tags: [] };
    for (const [header, target] of Object.entries(mapping)) {
      if (!target) continue;
      const raw = plainCell(row[header] ?? "");
      if (!raw) continue;
      switch (target) {
        case "roles":
          for (const r of splitList(raw)) {
            const role = normalizeRole(r);
            if (role) p.roles.push(role);
            else issues.push({ row: i + 1, message: `Unknown role "${r}" ignored` });
          }
          break;
        case "tags":
          p.tags.push(...splitList(raw));
          break;
        case "cadenceDays": {
          const n = Number.parseInt(raw, 10);
          if (Number.isFinite(n) && n > 0) p.cadenceDays = n;
          else issues.push({ row: i + 1, message: `Invalid cadence "${raw}" ignored` });
          break;
        }
        case "email":
          p.email = raw.toLowerCase();
          break;
        default:
          p[target] = raw;
      }
    }
    if (p.fullName) people.push(p);
    else issues.push({ row: i + 1, message: "Missing name; row skipped" });
  });
  return { people, issues };
}

/** Exact email matches against existing people, per FR-4. */
export function findDuplicates<T extends { email?: string | null }>(
  incoming: ImportedPerson[],
  existing: T[],
): Map<number, T> {
  const byEmail = new Map<string, T>();
  for (const e of existing) if (e.email) byEmail.set(e.email.toLowerCase(), e);
  const dupes = new Map<number, T>();
  incoming.forEach((p, i) => {
    if (p.email && byEmail.has(p.email)) dupes.set(i, byEmail.get(p.email)!);
  });
  return dupes;
}
