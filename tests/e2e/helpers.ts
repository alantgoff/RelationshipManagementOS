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
  /** Roles as stored ("founder", "deal_source"); none when omitted. */
  roles?: string[];
  /** The company they work at (spec 0007): linked, with its name written on the person as the app does. */
  company?: { id: string; name: string };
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
      insert into people (user_id, full_name, cadence_days, roles, company, company_id, created_at, updated_at)
      values (${E2E_USER}, ${o.name}, ${o.cadenceDays ?? null}, ${`{${(o.roles ?? []).join(",")}}`}::role[], ${o.company?.name ?? null}, ${o.company?.id ?? null}, ${edited}, ${edited}) returning id`;
    for (const n of o.metDaysAgo ?? []) {
      await sql`insert into interactions (user_id, person_id, type, occurred_at, summary) values (${E2E_USER}, ${id}, 'meeting', ${daysAgo(n)}, ${`Met ${n} days ago`})`;
    }
    return id;
  } finally {
    await sql.end();
  }
}

export interface SeedCompany {
  name: string;
  /** What it is to the owner; a startup when omitted. */
  kind?: "startup" | "portfolio" | "investor" | "lp" | "other";
  round?: "pre_seed" | "seed" | "series_a" | "series_b" | "growth";
  sector?: string;
  /** The deal's stage as stored ("new", "partner_meeting", "won"); no deal when omitted. */
  stage?: string;
  /** The stage was set this many days ago (default: now). */
  stageDaysAgo?: number;
  /** Tracking: the day to check back, YYYY-MM-DD. */
  revisitOn?: string;
  /** Who sent the deal: a person's id. */
  sourcePersonId?: string;
}

/**
 * Insert a company, with a deal whose clock started in the past when `stage`
 * is given (spec 0007): a stage's age is something the UI cannot produce.
 * Returns the company's id.
 */
export async function seedCompany(o: SeedCompany): Promise<string> {
  const sql = e2eDb();
  try {
    const since = o.stage ? new Date(Date.now() - (o.stageDaysAgo ?? 0) * 86_400_000) : null;
    const [{ id }] = await sql<{ id: string }[]>`
      insert into companies (user_id, name, kind, round, sector, deal_stage, deal_stage_since, revisit_on, source_person_id)
      values (${E2E_USER}, ${o.name}, ${o.kind ?? "startup"}, ${o.round ?? null}, ${o.sector ?? null}, ${o.stage ?? null}, ${since}, ${o.revisitOn ?? null}, ${o.sourcePersonId ?? null})
      returning id`;
    return id;
  } finally {
    await sql.end();
  }
}

/** Take every company out of the deal flow, so a test can say exactly what the Deals page holds. The companies stay. */
export async function clearDeals(): Promise<void> {
  const sql = e2eDb();
  try {
    await sql`update companies set deal_stage = null, deal_stage_since = null, revisit_on = null, pass_reason = null, pass_told_at = null where user_id = ${E2E_USER}`;
  } finally {
    await sql.end();
  }
}

/** Put the e2e owner at a level of the guided ramp (spec 0003), or back to seeing everything as the rest of the suite expects. */
export async function setRamp(state: { level: number; showAll: boolean }): Promise<void> {
  const sql = e2eDb();
  try {
    await sql`update user_settings set level = ${state.level}, level_seen = ${state.level}, show_all_features = ${state.showAll} where user_id = ${E2E_USER}`;
  } finally {
    await sql.end();
  }
}

/** True when the page scrolls sideways: something is wider than the screen. */
export const scrollsSideways = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);

/** This week's row for a person, wherever the list put them: under "can wait" when the week is full. */
export async function thisWeekRow(page: Page, name: string) {
  await page.goto("/");
  const canWait = page.getByTestId("can-wait");
  if (await canWait.count()) await canWait.locator("summary").click();
  return page.getByTestId("attention-row").filter({ hasText: name });
}
