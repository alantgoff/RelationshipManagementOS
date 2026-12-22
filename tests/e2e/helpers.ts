import { expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { E2E_USER } from "./global-setup";

export const isoDaysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
export const isoDaysFromNow = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let counter = 0;
/** Unique names keep tests independent even when the DB is shared across projects. */
export function uniq(base: string): string {
  counter += 1;
  return `${base} ${Date.now().toString(36)}${counter}`;
}

export async function createPerson(page: Page, name: string, roles: string[] = [], extra: Record<string, string> = {}): Promise<string> {
  await page.goto("/people/new");
  await page.getByLabel("Full name").fill(name);
  for (const r of roles) {
    // Role checkboxes are visually hidden inside a styled label; click the label text.
    await page.getByText(r, { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: r })).toBeChecked();
  }
  for (const [label, value] of Object.entries(extra)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Create person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
  return page.url().split("/").pop()!;
}

export interface LogOptions {
  type?: string;
  summary: string;
  date?: string;
  notes?: string;
  introducedTo?: string;
  followUps?: { description: string; due?: string }[];
}

/** Opens the log dialog on the current page (person page) and saves an interaction. */
export async function logInteraction(page: Page, opts: LogOptions): Promise<void> {
  await page.getByRole("button", { name: "Log interaction" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  if (opts.type) await dialog.getByLabel("Type").selectOption(opts.type);
  await dialog.getByLabel("Summary").fill(opts.summary);
  if (opts.date) await dialog.getByLabel("Date").fill(opts.date);
  if (opts.notes) await dialog.getByRole("textbox", { name: "Notes" }).fill(opts.notes);
  if (opts.introducedTo) await dialog.getByLabel("Introduced to").selectOption({ label: opts.introducedTo });
  for (const [i, f] of (opts.followUps ?? []).entries()) {
    await dialog.getByRole("button", { name: "+ Add follow-up" }).click();
    await dialog.getByLabel(`Follow-up ${i + 1}`, { exact: true }).fill(f.description);
    if (f.due) await dialog.getByLabel(`Follow-up ${i + 1} due date`).fill(f.due);
  }
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}

/** A connection to the e2e database, for state the UI can't produce (a record's age, a past the owner never typed in). End it when done. */
export const e2eDb = () => postgres(process.env.TEST_DATABASE_URL ?? "postgres://rmos:rmos@localhost:5432/rmos_test", { max: 1 });

export interface SeedPerson {
  name: string;
  /** Days between touches the owner aims for; no schedule when omitted. */
  cadenceDays?: number;
  /** The record was created, and last edited, this many days ago (default: now). */
  recordAgeDays?: number;
  /** One meeting for each entry, that many days ago. */
  metDaysAgo?: number[];
}

/**
 * Insert a person with a past: an old record and meetings on past days. The
 * meetings are saved now, as a backfill would be, so they teach a rhythm (spec
 * 0005) without giving the owner a measured weekly pace. Returns the person's id.
 */
export async function seedPerson(o: SeedPerson): Promise<string> {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  const sql = e2eDb();
  try {
    const edited = daysAgo(o.recordAgeDays ?? 0);
    const [{ id }] = await sql<{ id: string }[]>`
      insert into people (user_id, full_name, cadence_days, created_at, updated_at)
      values (${E2E_USER}, ${o.name}, ${o.cadenceDays ?? null}, ${edited}, ${edited}) returning id`;
    for (const n of o.metDaysAgo ?? []) {
      await sql`insert into interactions (user_id, person_id, type, occurred_at, summary) values (${E2E_USER}, ${id}, 'meeting', ${daysAgo(n)}, ${`Met ${n} days ago`})`;
    }
    return id;
  } finally {
    await sql.end();
  }
}
