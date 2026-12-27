import { expect, test } from "@playwright/test";
import { E2E_USER } from "./global-setup";
import { e2eDb, seedCompany, seedPerson, uniq } from "./helpers";

/**
 * One conversation reads the same wherever it shows: so many calendar days
 * ago, on the day it happened, both counted where the owner is. A person's
 * page, the People list and This week once counted 24-hour spans and printed
 * the server's date, a day away from the company page for part of every day.
 */

/** Honolulu keeps one offset all year, ten hours behind UTC, so its calendar is plain arithmetic. */
const ZONE = "Pacific/Honolulu";
const BEHIND_UTC = 10 * 3_600_000;
const DAY = 86_400_000;

interface Zone {
  timezone: string;
  chosen: boolean;
}

/** Put the e2e owner in a timezone, as if picked in Settings or not. Returns what was there, to put back. */
async function setZone(zone: Zone): Promise<Zone> {
  const sql = e2eDb();
  try {
    const [was] = await sql<Zone[]>`select timezone, timezone_chosen as chosen from user_settings where user_id = ${E2E_USER}`;
    await sql`update user_settings set timezone = ${zone.timezone}, timezone_chosen = ${zone.chosen} where user_id = ${E2E_USER}`;
    return was;
  } finally {
    await sql.end();
  }
}

test.describe("days since a conversation", () => {
  let before: Zone;
  test.beforeAll(async () => {
    before = await setZone({ timezone: ZONE, chosen: true });
  });
  test.afterAll(async () => {
    await setZone(before);
  });

  test("a person's page, the People list, This week and their company's page give one count and one date", async ({ page }) => {
    // A call five days ago on the owner's calendar, at 23:59:30 there. Fewer than five 24-hour spans have
    // passed whatever the hour is now, and in UTC (where the server runs) it was already the next day.
    const midnightThere = Math.floor((Date.now() - BEHIND_UTC) / DAY) * DAY;
    const thatDay = midnightThere - 5 * DAY;
    const at = new Date(thatDay + DAY - 30_000 + BEHIND_UTC);
    const printed = new Date(thatDay).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

    const company = uniq("Okapi Systems");
    const name = uniq("Raj Mehta");
    const companyId = await seedCompany({ name: company });
    const personId = await seedPerson({ name, roles: ["founder"], cadenceDays: 3, company: { id: companyId, name: company } });
    const sql = e2eDb();
    try {
      await sql`insert into interactions (user_id, person_id, type, occurred_at, summary) values (${E2E_USER}, ${personId}, 'call', ${at}, 'Late call')`;
    } finally {
      await sql.end();
    }

    await page.goto(`/people/${personId}`);
    await expect(page.getByText("last contact 5 days ago")).toBeVisible();
    await expect(page.getByTestId("timeline").getByTestId("timeline-item").locator("time")).toHaveText(printed);

    await page.goto(`/companies/${companyId}`);
    await expect(page.getByTestId("company-person").filter({ hasText: name })).toContainText("last spoke 5 days ago");
    await expect(page.getByTestId("company-timeline").getByTestId("timeline-item")).toContainText(printed);

    await page.goto("/people");
    await expect(page.getByTestId("person-row").filter({ hasText: name })).toContainText("5 days ago");

    // This week lists them wherever the week's size put them: under "can wait" when it is full.
    await page.goto("/");
    const canWait = page.getByTestId("can-wait");
    if (await canWait.count()) await canWait.locator("summary").click();
    await expect(page.getByTestId("attention-row").filter({ hasText: name })).toContainText("5 days ago · every 3d");
  });
});
