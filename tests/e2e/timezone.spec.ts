import { expect, test } from "@playwright/test";
import { E2E_USER } from "./global-setup";
import { e2eDb } from "./helpers";

/**
 * Spec 0006 section 5: until the owner picks a timezone in Settings, the
 * browser's is theirs, so "today" is their own day from the first page.
 */

async function withDb<T>(run: (sql: ReturnType<typeof e2eDb>) => Promise<T>): Promise<T> {
  const sql = e2eDb();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

const savedZone = () =>
  withDb(async (sql) => {
    const [row] = await sql<{ timezone: string; chosen: boolean }[]>`select timezone, timezone_chosen as chosen from user_settings where user_id = ${E2E_USER}`;
    return row ? { timezone: row.timezone, chosen: row.chosen } : null;
  });

/** The owner as the suite's setup leaves them: every feature on, no timezone chosen. */
const resetOwner = () =>
  withDb(async (sql) => {
    await sql`delete from user_settings where user_id = ${E2E_USER}`;
    await sql`insert into user_settings (user_id, show_all_features) values (${E2E_USER}, true)`;
  });

test.describe.configure({ mode: "serial" });

test.describe("the owner's timezone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  test.afterAll(resetOwner);

  test("an owner with no settings gets the browser's timezone after one page load", async ({ page }) => {
    await withDb((sql) => sql`delete from user_settings where user_id = ${E2E_USER}`);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "This week" })).toBeVisible();
    await expect.poll(savedZone).toEqual({ timezone: "America/Los_Angeles", chosen: false });
  });

  test("Settings opened first shows the timezone just taken from the browser, and saving keeps it", async ({ page }) => {
    // An owner from before the browser's timezone was offered: UTC on file, never chosen.
    await resetOwner();
    await page.goto("/settings");
    await expect(page.getByLabel("Timezone")).toHaveValue("America/Los_Angeles");
    expect(await savedZone()).toEqual({ timezone: "America/Los_Angeles", chosen: false });

    // Saving for any other reason stores what the box shows: their own zone, not the one it replaced.
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(await savedZone()).toEqual({ timezone: "America/Los_Angeles", chosen: true });
  });

  test("an owner who saved Settings keeps theirs", async ({ page, browser, baseURL }) => {
    await resetOwner();
    await page.goto("/settings");
    // The browser's zone arrives in the box first; typing while it does would leave both names in it.
    await expect(page.getByLabel("Timezone")).toHaveValue("America/Los_Angeles");
    await page.getByLabel("Timezone").fill("Europe/Berlin");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(await savedZone()).toEqual({ timezone: "Europe/Berlin", chosen: true });

    // A new browser session somewhere else offers nothing: the choice stands.
    const elsewhere = await browser.newContext({ baseURL, timezoneId: "Asia/Tokyo" });
    try {
      const visit = await elsewhere.newPage();
      await visit.goto("/", { waitUntil: "networkidle" });
      await expect(visit.getByRole("heading", { level: 1, name: "This week" })).toBeVisible();
      await visit.goto("/people", { waitUntil: "networkidle" });
    } finally {
      await elsewhere.close();
    }
    expect(await savedZone()).toEqual({ timezone: "Europe/Berlin", chosen: true });
  });
});
