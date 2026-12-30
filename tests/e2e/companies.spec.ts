import { expect, test, type Page } from "@playwright/test";
import { createPerson, e2eDb, isoDaysFromNow, logInteraction, seedCompany, seedPerson, uniq } from "./helpers";

/**
 * Spec 0007 sections 1, 2 and 4: a company is a record of its own, with the
 * people there, one timeline across them, and for a startup the deal the owner
 * is working.
 */

const stageSection = (page: Page, stage: string) => page.getByTestId(`deals-${stage}`);
const dealRow = (page: Page, company: string) => page.getByTestId("deal-row").filter({ hasText: company });
/** A YYYY-MM-DD day as the app writes it: "Mar 3". */
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

test.describe("a company page", () => {
  test("VC-7: one timeline across everyone there, with the people and their health", async ({ page }) => {
    const company = uniq("Fieldnote");
    const ceo = uniq("Jonas Weber");
    const cto = uniq("Sana Malik");
    const companyId = await seedCompany({ name: company, round: "seed", sector: "Dev tools", stage: "diligence", stageDaysAgo: 6 });
    const ceoId = await seedPerson({ name: ceo, roles: ["founder"], cadenceDays: 30, company: { id: companyId, name: company }, metDaysAgo: [9, 2] });
    await seedPerson({ name: cto, cadenceDays: 30, company: { id: companyId, name: company }, metDaysAgo: [5] });

    await page.goto(`/companies/${companyId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);
    await expect(page.getByTestId("company-facts")).toHaveText("Startup · Seed · Dev tools");

    const items = page.getByTestId("company-timeline").getByTestId("timeline-item");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("Met 2 days ago");
    await expect(items.nth(0)).toContainText(`Meeting with ${ceo}`);
    await expect(items.nth(1)).toContainText("Met 5 days ago");
    await expect(items.nth(1)).toContainText(`Meeting with ${cto}`);
    await expect(items.nth(2)).toContainText("Met 9 days ago");
    await expect(items.nth(2)).toContainText(`Meeting with ${ceo}`);

    const people = page.getByTestId("company-person");
    await expect(people).toHaveCount(2);
    await expect(people.filter({ hasText: ceo })).toContainText("last spoke 2 days ago");
    await expect(people.filter({ hasText: ceo }).locator("[data-health=fresh]")).toBeVisible();
    await expect(people.filter({ hasText: cto })).toContainText("last spoke 5 days ago");

    // The deal's step belongs to the first founder, and both pages say so.
    const card = page.getByTestId("deal-card");
    await expect(card.getByTestId("deal-stage")).toHaveText("Diligence");
    await expect(card.getByTestId("deal-clock")).toHaveText("for 6 days");
    await expect(card.getByTestId("deal-next").getByRole("link", { name: ceo })).toHaveAttribute("href", `/people/${ceoId}`);

    // A conversation logged from here lands on the same timeline.
    await people.filter({ hasText: cto }).getByRole("button", { name: "Log" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Summary").fill("Architecture walkthrough");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(items).toHaveCount(4);
    await expect(items.nth(0)).toContainText("Architecture walkthrough");
  });

  test("a founder's company is a startup; starting a deal puts it at New, and the founder's page moves it on", async ({ page }) => {
    const company = uniq("Northwind");
    const founder = uniq("Carla Mendes");
    await createPerson(page, founder, ["Founder"], { Company: company });
    const personUrl = page.url();
    await logInteraction(page, { summary: "First call" });

    // The company's name on the person is the way in.
    await page.getByTestId("person-company").click();
    await page.waitForURL(/\/companies\/[0-9a-f-]{36}$/);
    const companyUrl = page.url();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);
    await expect(page.getByTestId("company-facts")).toHaveText("Startup");
    await expect(page.getByTestId("company-person")).toContainText(founder);

    const card = page.getByTestId("deal-card");
    await expect(card).toContainText(`${company} is not in your deal flow.`);
    await card.getByRole("button", { name: "Start a deal" }).click();
    await expect(card.getByTestId("deal-stage")).toHaveText("New");
    await expect(page.getByLabel("Deal stage")).toHaveValue("new");
    await expect(card.getByTestId("deal-next")).toContainText(`Move ${company} to Met`);

    await page.goto("/deals");
    await expect(stageSection(page, "new")).toContainText(company);

    // The founder's page shows where the deal stands, and its next step is one tap.
    await page.goto(personUrl);
    await expect(page.getByTestId("person-deal-stage")).toHaveText("Deal: New");
    const step = page.getByTestId("next-step");
    await expect(step.getByTestId("next-step-title")).toContainText(`Move ${company} to Met`);
    await expect(step.getByTestId("next-step-why")).toHaveText("You spoke today, but the deal still says New.");
    await step.getByRole("button", { name: `Move ${company} to Met` }).click();
    await expect(page.getByTestId("person-deal-stage")).toHaveText("Deal: Met");
    await expect(step.getByRole("button", { name: `Move ${company} to Met` })).toHaveCount(0);

    // VC-5: Invested makes it a portfolio company.
    await page.goto(companyUrl);
    await page.getByLabel("Deal stage").selectOption("won");
    await expect(page.getByTestId("deal-stage")).toHaveText("Invested");
    await expect(page.getByTestId("company-facts")).toHaveText("Portfolio");
  });

  test("a new company goes into the deal flow, takes who you're talking to and who sent it", async ({ page }) => {
    const company = uniq("Orchard Labs");
    const sender = uniq("Paul Chen");
    await seedPerson({ name: sender, roles: ["deal_source"] });

    await page.goto("/deals");
    await page.getByRole("link", { name: "+ New company" }).click();
    await page.getByLabel("Name").fill(company);
    await page.getByLabel("Round").selectOption("seed");
    await page.getByLabel("Sector").fill("Consumer");
    // An amount is written the way an investor says it; one that cannot be read is asked for again, and nothing is saved.
    await page.getByLabel("Raising (US dollars)").fill("a few million");
    await page.getByRole("button", { name: "Create company" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Write what they are raising like 3M, 750k or 2,500,000." })).toBeVisible();
    await page.getByLabel("Raising (US dollars)").fill("3.5m");
    await expect(page.getByRole("checkbox", { name: /Add it to your deal flow/ })).toBeChecked();
    await page.getByRole("button", { name: "Create company" }).click();
    await page.waitForURL(/\/companies\/[0-9a-f-]{36}$/);
    const companyUrl = page.url();

    const card = page.getByTestId("deal-card");
    await expect(card.getByTestId("deal-stage")).toHaveText("New");
    await expect(page.getByTestId("company-facts")).toHaveText("Startup · Seed · Consumer");
    await expect(card).toContainText("$3.5M");

    // Who sent it, from the owner's own people.
    await card.getByLabel("Who sent it").selectOption({ label: sender });
    await expect(card.getByRole("link", { name: sender })).toBeVisible();

    // Nobody is attached yet: the card asks, and the form arrives with the company filled in.
    await card.getByRole("link", { name: "Add who you're talking to" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`New person at ${company}`);
    await expect(page.getByLabel("Company")).toHaveValue(company);
    await expect(page.getByRole("checkbox", { name: "Founder" })).toBeChecked();
    const founder = uniq("Tomas Rey");
    await page.getByLabel("Full name").fill(founder);
    await page.getByRole("button", { name: "Create person" }).click();
    await page.waitForURL(/\/people\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("person-company")).toHaveText(company);
    await expect(page.getByTestId("person-deal-stage")).toHaveText("Deal: New");
    await expect(page.getByTestId("next-step-title")).toContainText(`Take ${sender.split(" ")[0]}'s intro to ${company}`);

    await page.goto(companyUrl);
    await expect(page.getByTestId("deal-next").getByRole("link", { name: founder })).toBeVisible();
    await expect(page.getByLabel("Who sent it")).toHaveValue(/[0-9a-f-]{36}/);

    // The same name, any case, is the same company: the form says so before saving.
    await page.goto("/companies/new");
    await page.getByLabel("Name").fill(company.toUpperCase());
    await expect(page.getByRole("status").filter({ hasText: "You already have" }).getByRole("link", { name: company })).toHaveAttribute("href", new URL(companyUrl).pathname);
    await expect(page.getByRole("button", { name: "Create company" })).toBeDisabled();
  });

  test("tracking keeps a day to check back; a pass keeps its reason; removing the deal keeps the company", async ({ page }) => {
    const company = uniq("Tessera");
    const companyId = await seedCompany({ name: company, stage: "met", stageDaysAgo: 3 });
    await seedPerson({ name: uniq("Aiko Tanaka"), roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [3] });

    await page.goto(`/companies/${companyId}`);
    const card = page.getByTestId("deal-card");
    await page.getByLabel("Deal stage").selectOption("tracking");
    // VC-5: with no day given, it is 90 days out.
    const checkBack = page.getByLabel("Check back on");
    await expect(checkBack).toHaveValue(isoDaysFromNow(90));
    const soon = isoDaysFromNow(5);
    await checkBack.fill(soon);
    await card.getByRole("button", { name: "Save" }).click();
    await expect(card.getByTestId("deal-clock")).toHaveText(`Check back ${shortDay(soon)}`);
    // Picked just now, for a day less than a week off: the owner is not asked to check back at once.
    await expect(card.getByTestId("deal-next")).not.toContainText("Check back with");
    // The same day picked last week is coming up, and is asked for.
    const sql = e2eDb();
    await sql`update companies set revisit_set_at = now() - interval '7 days', deal_stage_since = now() - interval '7 days' where id = ${companyId}`;
    await sql.end();
    await page.reload();
    await expect(card.getByTestId("deal-next")).toContainText(`Check back with ${company}`);
    // Tracking is where a deal rests: nothing to move it to in one tap.
    await expect(card.getByRole("button", { name: /^Move to/ })).toHaveCount(0);

    await page.goto("/deals");
    const row = stageSection(page, "tracking").getByTestId("deal-row").filter({ hasText: company });
    await expect(row).toContainText(`Check back ${shortDay(soon)}`);
    await expect(row.getByTestId("deal-next")).toContainText(`You planned to check back on ${shortDay(soon)}.`);

    // Leaving tracking drops the day; a pass asks why and keeps the answer.
    await page.goto(`/companies/${companyId}`);
    await page.getByLabel("Deal stage").selectOption("passed");
    await expect(page.getByLabel("Check back on")).toHaveCount(0);
    await page.getByLabel("Why you passed").fill("Too early for us");
    // Save is disabled while it saves too, so the answer is what says it is safe to reload.
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.ok());
    await card.getByRole("button", { name: "Save" }).click();
    await saved;
    await expect(card.getByRole("button", { name: "Save" })).toBeDisabled();
    await page.reload();
    await expect(page.getByLabel("Why you passed")).toHaveValue("Too early for us");

    await card.getByRole("button", { name: "Remove from deal flow" }).click();
    await expect(card).toContainText(`${company} is not in your deal flow.`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);
    await page.goto("/deals");
    await expect(dealRow(page, company)).toHaveCount(0);
  });

  test("the company form edits what it is; archiving hides it from the lists, and restoring brings it back", async ({ page }) => {
    const company = uniq("Alder Capital");
    const renamed = uniq("Alder Family Office");
    const person = uniq("Ruth Alder");
    const companyId = await seedCompany({ name: company, kind: "other" });
    const personId = await seedPerson({ name: person, company: { id: companyId, name: company } });

    await page.goto(`/companies/${companyId}`);
    await page.getByRole("link", { name: "Edit" }).click();
    await page.getByLabel("Name").fill(renamed);
    await page.getByLabel("What it is to you").selectOption("lp");
    await page.getByLabel("Location").fill("Boston");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(new RegExp(`/companies/${companyId}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(renamed);
    await expect(page.getByTestId("company-facts")).toHaveText("LP · Boston");
    // An LP is not a deal.
    await expect(page.getByTestId("deal-card")).toHaveCount(0);
    // VC-1: renaming the company renames it on its people.
    await page.goto(`/people/${personId}`);
    await expect(page.getByTestId("person-company")).toHaveText(renamed);

    // Companies is "who do I know at": search and the kind filter find it.
    await page.goto("/companies");
    await page.getByLabel("Search").fill(renamed);
    await page.getByLabel("Kind").selectOption("lp");
    await page.getByRole("button", { name: "Apply" }).click();
    const rows = page.getByTestId("company-row");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("1 person");
    await rows.getByRole("link", { name: renamed }).click();

    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByTestId("company-archived")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
    await page.goto(`/companies?q=${encodeURIComponent(renamed)}`);
    await expect(page.getByTestId("company-row")).toHaveCount(0);
    await page.getByRole("link", { name: "Show archived" }).click();
    // Typed any sooner, the search would still be the page's before, which leaves archived companies out.
    await expect(page.getByRole("link", { name: "Hide archived" })).toBeVisible();
    await page.getByLabel("Search").fill(renamed);
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("company-row")).toContainText("Archived");
    await page.getByRole("link", { name: renamed }).click();
    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByTestId("company-archived")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit" })).toBeVisible();
  });
});
