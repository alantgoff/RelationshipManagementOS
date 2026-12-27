import { expect, test, type Page } from "@playwright/test";
import { clearDeals, createPerson, seedCompany, seedPerson, uniq } from "./helpers";

/**
 * Companies as they are written on a person. Correcting a company's name
 * there (review findings 11, 21 and 36): the form asks whether the company was
 * renamed or the person moved, and a rename leaves one company with its deal
 * and its founder. And a company typed before anyone there had a role
 * (findings 10, 22 and 35) takes its kind once a role says what it is.
 */

const companyBox = (page: Page) => page.getByLabel("Company", { exact: true });
const companyChange = (page: Page) => page.getByTestId("company-change");
/** The Companies list narrowed to the names of one test. */
const companiesNamed = async (page: Page, token: string) => {
  await page.goto(`/companies?q=${encodeURIComponent(token)}`);
  return page.getByTestId("company-row");
};

/** A startup at Term sheet with its founder and a colleague. `token` is the part of its name no other test shares. */
async function startupAtTermSheet(base: string) {
  const company = uniq(base);
  const token = company.slice(base.length + 1);
  const founder = uniq("Priya Shah");
  const companyId = await seedCompany({ name: company, round: "seed", sector: "AI", stage: "term_sheet", stageDaysAgo: 4 });
  const founderId = await seedPerson({ name: founder, roles: ["founder"], cadenceDays: 30, company: { id: companyId, name: company }, metDaysAgo: [4] });
  await seedPerson({ name: uniq("Marc Olsen"), cadenceDays: 30, company: { id: companyId, name: company } });
  return { company, token, founder, companyId, founderId };
}

test.describe("fixing a company's name on a person", () => {
  test("moving the only person there says the deal stays behind with nobody attached", async ({ page }) => {
    const company = uniq("Halcyno");
    const other = uniq("Halcyon");
    const companyId = await seedCompany({ name: company, stage: "term_sheet", stageDaysAgo: 4 });
    await seedCompany({ name: other });
    const id = await seedPerson({ name: uniq("Priya Shah"), roles: ["founder"], cadenceDays: 30, company: { id: companyId, name: company } });
    await page.goto(`/people/${id}/edit`);
    await companyBox(page).fill(other);
    await expect(companyChange(page)).toHaveText(`Moves Priya to ${other}.`);
    await expect(page.getByTestId("deal-left-behind")).toHaveText(`${company}'s deal (Term sheet) stays there, with nobody attached.`);
    // A new name asks first; only a move leaves the deal.
    await companyBox(page).fill(uniq("Northwind"));
    await expect(page.getByTestId("deal-left-behind")).toHaveCount(0);
    await page.getByRole("radio", { name: /^Priya moved to/ }).check();
    await expect(page.getByTestId("deal-left-behind")).toBeVisible();
    await page.getByRole("radio", { name: /^Rename/ }).check();
    await expect(page.getByTestId("deal-left-behind")).toHaveCount(0);
  });

  test("rename: one company, under its new name, with its deal and its founder", async ({ page }) => {
    const { company, token, founder, companyId, founderId } = await startupAtTermSheet("Halcyno");
    const fixed = company.replace("Halcyno", "Halcyon");

    await page.goto(`/people/${founderId}/edit`);
    await expect(companyBox(page)).toHaveValue(company);
    await expect(companyChange(page)).toHaveCount(0);
    await companyBox(page).fill(fixed);

    // Asked, with nothing chosen for the owner.
    await expect(companyChange(page)).toContainText(`Did ${company} change its name, or did Priya move?`);
    const rename = page.getByRole("radio", { name: `Rename ${company} to ${fixed}, for everyone there` });
    const move = page.getByRole("radio", { name: `Priya moved to ${fixed}, a different company` });
    await expect(rename).not.toBeChecked();
    await expect(move).not.toBeChecked();

    // Saving without an answer is refused, beside the question, and nothing is saved.
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(companyChange(page).getByRole("alert")).toHaveText("Choose one to save.");
    await expect(page).toHaveURL(new RegExp(`/people/${founderId}/edit$`));

    await rename.check();
    await expect(companyChange(page).getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/people/${founderId}$`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText(founder);
    await expect(page.getByTestId("person-company")).toHaveText(fixed);
    await expect(page.getByTestId("person-deal-stage")).toHaveText("Deal: Term sheet");

    // One company, not two: the same record, with everyone still there.
    const rows = await companiesNamed(page, token);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(fixed);
    await expect(rows).toContainText("Deal: Term sheet");
    await expect(rows).toContainText("2 people");

    // Its deal still has its founder, so it still has a next step.
    await page.goto(`/companies/${companyId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(fixed);
    const card = page.getByTestId("deal-card");
    await expect(card.getByTestId("deal-stage")).toHaveText("Term sheet");
    await expect(card.getByTestId("deal-next").getByRole("link", { name: founder })).toHaveAttribute("href", `/people/${founderId}`);
    await page.goto("/deals");
    const deal = page.getByTestId("deals-term_sheet").getByTestId("deal-row").filter({ hasText: fixed });
    await expect(deal).toHaveCount(1);
    await expect(deal).not.toContainText("Add who you're talking to");
  });

  test("move: the person joins a new company and the old one keeps its deal", async ({ page }) => {
    const { company, token, companyId, founderId } = await startupAtTermSheet("Fennel");
    const next = `Juniper ${token}`;

    await page.goto(`/people/${founderId}/edit`);
    await companyBox(page).fill(next);
    await page.getByRole("radio", { name: `Priya moved to ${next}, a different company` }).check();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/people/${founderId}$`));
    await expect(page.getByTestId("person-company")).toHaveText(next);
    await expect(page.getByTestId("person-deal-stage")).toHaveCount(0);

    const rows = await companiesNamed(page, token);
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: company })).toContainText("Deal: Term sheet");
    await expect(rows.filter({ hasText: company })).toContainText("1 person");
    await page.goto(`/companies/${companyId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);
    await expect(page.getByTestId("deal-stage")).toHaveText("Term sheet");
  });

  test("a company the owner already has is offered, and choosing it is a move with no question", async ({ page }) => {
    const { company, token, founderId } = await startupAtTermSheet("Saltmarsh");
    const other = `Tidewater ${token}`;
    await seedCompany({ name: other });

    // The Company box suggests the owner's companies, so a co-founder lands in the one that is there.
    await page.goto("/people/new");
    await expect(companyBox(page)).toHaveAttribute("list", "company-names");
    await expect(page.locator("datalist#company-names option").and(page.locator(`[value="${company}"]`))).toHaveCount(1);
    await expect(page.locator("datalist#company-names option").and(page.locator(`[value="${other}"]`))).toHaveCount(1);

    await page.goto(`/people/${founderId}/edit`);
    await companyBox(page).fill(other.toLowerCase());
    await expect(companyChange(page)).toHaveText(`Moves Priya to ${other}.`);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/people/${founderId}$`));
    await expect(page.getByTestId("person-company")).toHaveText(other);
    await expect(await companiesNamed(page, token)).toHaveCount(2);
  });

  test("a change of case alone renames the company, without a question", async ({ page }) => {
    const { company, token, founderId } = await startupAtTermSheet("Quillbase");
    const fixed = company.replace("Quillbase", "QuillBase");

    await page.goto(`/people/${founderId}/edit`);
    await companyBox(page).fill(fixed);
    await expect(companyChange(page)).toHaveText(`Renames ${company} to ${fixed}, for everyone there.`);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/people/${founderId}$`));
    await expect(page.getByTestId("person-company")).toHaveText(fixed);

    const rows = await companiesNamed(page, token);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(fixed);
    await expect(rows).toContainText("Deal: Term sheet");
  });
});

test.describe("a company typed before anyone there had a role", () => {
  test("becomes a startup when Founder is ticked, and the Deals empty state leads to the owner's companies", async ({ page }) => {
    const startup = uniq("Borealis");
    const firm = uniq("Riverbend");
    const founderId = await createPerson(page, uniq("Bo Builder"), [], { Company: startup });
    await page.getByTestId("person-company").click();
    await page.waitForURL(/\/companies\/[0-9a-f-]{36}$/);
    const startupUrl = page.url();
    await expect(page.getByTestId("company-facts")).toHaveText("Other");
    await createPerson(page, uniq("Paul Reyes"), [], { Company: firm });

    await page.goto(`/people/${founderId}/edit`);
    await page.getByText("Founder", { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Founder" })).toBeChecked();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/people/${founderId}$`));
    await page.goto(startupUrl);
    await expect(page.getByTestId("company-facts")).toHaveText("Startup");

    // With no deal yet, the way in from Deals lists every company, whatever its kind: a deal can start on any of them.
    await clearDeals();
    await page.goto("/deals");
    await page.getByTestId("deals-empty").getByRole("link", { name: "Or start a deal with a company you already know" }).click();
    await page.waitForURL(/\/companies$/);
    const rows = page.getByTestId("company-row");
    await expect(rows.filter({ hasText: startup })).toContainText("Startup");
    await expect(rows.filter({ hasText: firm })).toContainText("Other");
  });
});
