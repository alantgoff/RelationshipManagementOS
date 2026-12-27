import { expect, test, type Page } from "@playwright/test";
import { e2eDb, scrollsSideways, seedCompany, seedPerson, setRamp, uniq } from "./helpers";

/** Spec 0009: the knowledge graph and the database views. */

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const row = (page: Page, name: string) => page.getByTestId("table-row").filter({ hasText: name });

async function seedNetwork() {
  const tag = uniq("Net");
  const company = `${tag} Robotics`;
  const [sender, founder] = [`${tag} Sender`, `${tag} Founder`];
  const senderId = await seedPerson({ name: sender, roles: ["deal_source"], recordAgeDays: 90 });
  const companyId = await seedCompany({ name: company, round: "seed", stage: "diligence", stageDaysAgo: 6, sourcePersonId: senderId });
  const founderId = await seedPerson({ name: founder, roles: ["founder"], cadenceDays: 30, company: { id: companyId, name: company }, metDaysAgo: [2] });
  return { tag, company, sender, founder, founderId };
}

test("IN-5: search finds a node, and its links lead from one to the next", async ({ page }) => {
  const n = await seedNetwork();
  await page.goto("/");
  await nav(page).getByRole("link", { name: "Intelligence" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Intelligence");

  await page.getByLabel("Search the graph").fill(n.founder);
  await expect(page.getByTestId("graph-matches").getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("record-panel");
  const title = panel.getByRole("heading", { level: 2 });
  const connections = panel.getByTestId("record-profile");
  await expect(title).toHaveText(n.founder);
  await expect(panel.getByTestId("record-fields")).toContainText("Fresh");
  await expect(panel.getByRole("link", { name: "Open full page" })).toHaveAttribute("href", `/people/${n.founderId}`);
  await connections.getByRole("button", { name: n.company }).click();
  await expect(title).toHaveText(n.company);
  await panel.getByRole("button", { name: "People" }).click();
  await expect(panel.getByTestId("record-people")).toContainText(n.founder);
  await panel.getByRole("button", { name: "Profile" }).click();
  await connections.getByRole("button", { name: `${n.company} deal` }).click();
  await expect(title).toHaveText(`${n.company} deal`);
  await expect(panel.getByTestId("record-fields")).toContainText("Diligence");
  await expect(panel.getByTestId("record-fields")).toContainText("for 6 days");
  await panel.getByRole("button", { name: "Activity" }).click();
  await expect(panel.getByTestId("activity-item").first()).toContainText("Met 2 days ago");
  await expect(panel.getByTestId("activity-item").first()).toContainText(`Meeting with ${n.founder}`);
  expect(await scrollsSideways(page)).toBe(false);

  // The chosen node sits in the middle of what the panel leaves free, so a click there opens it again.
  await panel.getByRole("button", { name: "Profile" }).click();
  await connections.getByRole("button", { name: n.sender }).click();
  await expect(title).toHaveText(n.sender);
  const canvas = page.getByTestId("network-canvas");
  const [frame, cover] = [(await canvas.boundingBox())!, (await panel.boundingBox())!];
  const right = cover.x <= 0 ? frame.x + frame.width : Math.min(cover.x, frame.x + frame.width);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await canvas.click({ position: { x: (right - frame.x) / 2, y: frame.height / 2 } });
  await expect(title).toHaveText(n.sender);
  expect(await scrollsSideways(page)).toBe(false);
});

test("IN-2, IN-3: the slider goes back in time, and the legend hides a kind", async ({ page }) => {
  const n = await seedNetwork();
  await page.goto("/intelligence");
  const slider = page.getByRole("slider");
  const day = page.getByTestId("graph-day");
  const today = await day.innerText();
  await page.getByLabel("Search the graph").fill(n.tag);
  await expect(page.getByTestId("graph-matches").getByRole("button")).toHaveCount(4);

  const end = Number(await slider.getAttribute("max"));
  await slider.fill(String(end - 30));
  await expect(page.getByTestId("graph-matches").getByRole("button")).toHaveText([n.sender]);
  await slider.fill(String(end));
  await expect(day).toHaveText(today);

  await page.getByRole("button", { name: /^Deals/ }).click();
  await expect(page.getByTestId("graph-matches").getByRole("button")).toHaveCount(3);

  await page.getByRole("button", { name: "Play how your network grew" }).click();
  await expect(day).not.toHaveText(today);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Play how your network grew" })).toBeVisible();
});

test("IN-4: tables search, filter, sort, and remember their columns", async ({ page }) => {
  const n = await seedNetwork();
  await page.goto("/intelligence?view=people");
  await page.getByLabel("Search people").fill(n.tag);
  await expect(page.getByTestId("table-row")).toHaveCount(2);
  await expect(row(page, n.founder).getByRole("link", { name: n.company })).toBeVisible();

  await page.getByRole("button", { name: "Name" }).click();
  await expect(page.getByTestId("table-row").first()).toContainText(n.founder);
  await page.getByRole("button", { name: "Name" }).click();
  await expect(page.getByTestId("table-row").first()).toContainText(n.sender);

  await page.locator("summary", { hasText: "Filter" }).click();
  await page.getByRole("checkbox", { name: "Deal source" }).check();
  await expect(page.getByTestId("table-row")).toHaveCount(1);
  await expect(row(page, n.sender)).toBeVisible();
  // The menu stays open for another choice, by its label too, and closes on the way out.
  await page.getByText("Fresh", { exact: true }).last().click();
  await expect(page.getByTestId("table-empty")).toBeVisible();
  await page.getByRole("checkbox", { name: "Fresh" }).uncheck();
  await page.getByLabel("Search people").click();
  await expect(page.getByRole("checkbox", { name: "Deal source" })).toBeHidden();

  await page.locator("summary", { hasText: "Columns" }).click();
  await page.getByRole("checkbox", { name: "Roles" }).check();
  await expect(page.getByRole("columnheader", { name: "Roles" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("columnheader", { name: "Roles" })).toBeVisible();

  await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Deals" }).click();
  await expect(page.getByRole("columnheader", { name: "Sent by" })).toBeVisible();
  await page.getByLabel("Search deals").fill(n.company);
  await expect(row(page, n.company)).toContainText("Diligence");
  await expect(row(page, n.company)).toContainText(n.sender);
  await row(page, n.company).getByRole("button", { name: n.company }).click();
  await expect(page.getByTestId("record-panel")).toContainText(`${n.company} deal`);
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Search deals").fill("no such deal");
  await page.getByRole("button", { name: "Show them all" }).click();
  await expect(row(page, n.company)).toHaveCount(1);
  expect(await scrollsSideways(page)).toBe(false);
});

test("IN-4: a long table is read a page at a time", async ({ page }) => {
  const tag = uniq("Paged");
  const sql = e2eDb();
  try {
    await sql`insert into people (user_id, full_name) select 'e2e-user', ${tag} || ' ' || n from generate_series(1, 30) n`;
    await page.goto("/intelligence?view=people");
    await page.getByLabel("Search people").fill(tag);
    await expect(page.getByTestId("table-page")).toHaveText("Page 1 of 2");
    await expect(page.getByTestId("table-row")).toHaveCount(25);
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByTestId("table-row")).toHaveCount(5);
    await page.getByLabel("Show", { exact: false }).selectOption("50");
    await expect(page.getByTestId("table-row")).toHaveCount(30);
  } finally {
    await sql`delete from people where full_name like ${`${tag}%`}`;
    await sql.end();
  }
});

test("IN-6: below level 3 there is no entry, and the page says when it arrives", async ({ page }) => {
  await setRamp({ level: 2, showAll: false });
  try {
    await page.goto("/intelligence");
    await expect(page.getByTestId("deal-flow-locked")).toContainText("Intelligence unlocks at level 3");
    await expect(nav(page).getByRole("link", { name: "Intelligence" })).toHaveCount(0);
  } finally {
    await setRamp({ level: 1, showAll: true });
  }
});
