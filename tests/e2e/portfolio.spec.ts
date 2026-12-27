import { expect, test, type Locator, type Page } from "@playwright/test";
import { e2eDb, seedCompany, seedPerson, setRamp, thisWeekRow, uniq } from "./helpers";
import { E2E_USER } from "./global-setup";

/**
 * Portfolio support in the browser (spec 0008 sections 4 and 5): an ask taken
 * on, someone suggested, moved along one tap at a time and closed; what each
 * page shows of it; and what the guided ramp keeps back (PS-9).
 */

/** A portfolio company, its founder, and an operator who looks right for a sales hire. */
async function okapi() {
  const company = uniq("Okapi");
  const founder = uniq("Raj Mehta");
  const helper = uniq("Ines Duarte");
  const companyId = await seedCompany({ name: company, kind: "portfolio", round: "series_a", sector: "Robotics", stage: "won", stageDaysAgo: 300 });
  const founderId = await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [50], recordAgeDays: 300 });
  const helperId = await seedPerson({ name: helper, roles: ["operator"], metDaysAgo: [3], recordAgeDays: 100 });
  const sql = e2eDb();
  await sql`update people set title = ${`VP Sales ${helper}`} where id = ${helperId}`;
  await sql.end();
  return { company, companyId, founder, founderId, helper, helperId };
}

/** Insert an ask as if taken on in the past; returns its id. */
async function seedAsk(companyId: string, title: string, daysAgo = 0): Promise<string> {
  const sql = e2eDb();
  try {
    const [{ id }] = await sql<{ id: string }[]>`insert into asks (user_id, company_id, kind, title, opened_at) values (${E2E_USER}, ${companyId}, 'hire', ${title}, now() - ${daysAgo} * interval '1 day') returning id`;
    return id;
  } finally {
    await sql.end();
  }
}
async function seedCandidate(askId: string, personId: string, state: string, daysAgo: number): Promise<void> {
  const sql = e2eDb();
  await sql`insert into ask_candidates (user_id, ask_id, person_id, state, state_since) values (${E2E_USER}, ${askId}, ${personId}, ${state}, now() - ${daysAgo} * interval '1 day')`;
  await sql.end();
}
const asks = (page: Page) => page.getByTestId("asks");

test.describe("what a portfolio company needs", () => {
  test("an ask is taken on from the Portfolio page, answered by someone in the network, and closed", async ({ page }) => {
    const { company, companyId, founder, helper, helperId } = await okapi();
    await page.goto("/portfolio");
    const card = page.getByTestId("portfolio-company").filter({ hasText: company });
    await expect(card).toContainText(founder);
    await expect(card).toContainText("last spoke 50 days ago");
    await expect(page.getByTestId("quiet-founder").filter({ hasText: founder })).toContainText(`${company} · 50 days ago`);

    await card.getByRole("button", { name: "+ Ask" }).click();
    const form = card.getByTestId("ask-form");
    await expect(form.getByLabel("They need")).toHaveValue("hire");
    await form.getByLabel("In a few words").fill("VP Sales");
    await form.getByRole("button", { name: "Take it on" }).click();
    await expect(form).toHaveCount(0);
    await expect(card.getByTestId("portfolio-ask")).toContainText("VP Sales taken on today");
    await card.getByRole("link", { name: "See who might help" }).click();
    await page.waitForURL(`**/companies/${companyId}#asks`);

    // Backed long ago: what they need comes before how the deal went.
    expect((await asks(page).boundingBox())!.y).toBeLessThan((await page.getByTestId("deal-card").boundingBox())!.y);
    // Someone right for it is suggested, with why; one tap puts them on it.
    const ask = asks(page).getByTestId("open-ask");
    const suggested = ask.getByTestId("helper").filter({ hasText: helper });
    await expect(suggested).toContainText("Operator");
    await suggested.getByRole("button", { name: "Add" }).click();
    const row = ask.getByTestId("candidate").filter({ hasText: helper });
    await expect(row).toContainText("Idea");
    await expect(suggested).toHaveCount(0);
    await row.getByRole("button", { name: "Asked them" }).click();
    await expect(row).toContainText("Asked today");
    // A tap by mistake has a way back.
    await row.getByRole("button", { name: "Back to idea" }).click();
    await expect(row).toContainText("Idea");
    await row.getByRole("button", { name: "Asked them" }).click();
    await expect(row).toContainText("Asked today");
    // On a phone the next button is under the same finger: a tap this soon would be the same tap.
    await page.waitForTimeout(700);
    await row.getByRole("button", { name: "Intro made" }).click();
    await expect(row).toContainText("Introduced today");

    await page.goto(`/people/${helperId}`);
    await expect(page.getByTestId("helping-with")).toContainText(`VP Sales for ${company}`);
    await expect(page.getByTestId("helping-with")).toContainText("Introduced today");

    // Closed as done, whoever's intro did it can still be marked as having helped.
    await page.goto(`/companies/${companyId}`);
    await ask.getByRole("button", { name: "Done" }).click();
    await expect(ask).toHaveCount(0);
    await asks(page).getByText("Closed (1)").click();
    const closed = asks(page).getByTestId("closed-ask");
    await expect(closed).toContainText("VP Sales · done");
    await closed.getByRole("button", { name: "They helped" }).click();
    await expect(closed).toContainText("Helped today");
    await closed.getByRole("button", { name: "Reopen" }).click();
    await expect(ask).toHaveCount(1);
  });

  test("a double tap is one tap: nothing slides under the finger and moves too", async ({ page }) => {
    const { companyId, helper, helperId } = await okapi();
    const first = await seedAsk(companyId, "VP Sales", 4);
    await seedAsk(companyId, "Head of Finance", 3);
    await seedCandidate(first, helperId, "idea", 1);
    await page.goto(`/companies/${companyId}#asks`);
    const row = asks(page).getByTestId("candidate").filter({ hasText: helper });
    /** Tap where a button is, then again on the same spot as soon as the page has changed. */
    const twice = async (button: Locator, changed: () => Promise<void>) => {
      const box = (await button.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.click(x, y);
      await changed();
      await page.mouse.click(x, y);
    };
    await twice(row.getByRole("button", { name: "Asked them" }), () => expect(row).toContainText("Asked today"));
    await page.waitForTimeout(700);
    await page.reload();
    await expect(row).toContainText("Asked today");

    const open = asks(page).getByTestId("open-ask");
    await expect(open).toHaveCount(2);
    await twice(open.first().getByRole("button", { name: "Done" }), () => expect(open).toHaveCount(1));
    await page.waitForTimeout(700);
    await page.reload();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText("Head of Finance");
  });

  test("an ask is edited in place, and one no longer needed is dropped", async ({ page }) => {
    const { companyId } = await okapi();
    await seedAsk(companyId, "VP Sales", 4);
    // A long name among the people to pick from must not make the page wider than a phone.
    await seedPerson({ name: uniq("Maximiliana Featherstonehaugh-Cholmondeley of Wolverhampton") });
    await page.goto(`/companies/${companyId}`);
    await expect(asks(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    const ask = asks(page).getByTestId("open-ask");
    await expect(ask).toContainText("A hire · taken on 4 days ago");
    await ask.getByRole("button", { name: "Edit" }).click();
    await ask.getByLabel("They need").selectOption("advice");
    await ask.getByLabel("In a few words").fill("Someone who has hired a VP Sales");
    await ask.getByLabel(/^What would make someone right/).fill("At Series A, in hardware");
    await ask.getByRole("button", { name: "Save" }).click();
    await expect(ask.getByRole("heading", { level: 3 })).toHaveText("Someone who has hired a VP Sales");
    await expect(ask).toContainText("Advice · taken on 4 days ago");
    await expect(ask).toContainText("At Series A, in hardware");
    // Anyone the owner knows, not only those suggested.
    const outsider = ask.getByLabel("Someone else for Someone who has hired a VP Sales");
    await expect(ask.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    const name = (await outsider.locator("option").nth(1).textContent())!;
    await outsider.selectOption({ index: 1 });
    await ask.getByRole("button", { name: "Add", exact: true }).click();
    const row = ask.getByTestId("candidate").filter({ hasText: name });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Remove" }).click();
    await expect(row).toHaveCount(0);
    // "No longer needed" can slide under the finger that tapped Remove, where a tap within half a second counts as the same one.
    await page.waitForTimeout(600);
    await ask.getByRole("button", { name: "No longer needed" }).click();
    await expect(ask).toHaveCount(0);
    await expect(asks(page).getByTestId("closed-ask")).toContainText("no longer needed");
  });

  test("the next step names who to ask, and one tap says they were asked; a stale tap changes nothing and says so", async ({ page, context }) => {
    const { company, companyId, helper, helperId } = await okapi();
    await seedCandidate(await seedAsk(companyId, "VP Sales", 6), helperId, "idea", 3);
    const url = `/people/${helperId}`;
    await page.goto(url);
    const step = page.getByTestId("next-step");
    await expect(page.getByTestId("next-step-title")).toContainText(`if they're open to meeting ${company}`);
    const stale = await context.newPage();
    await stale.goto(url);

    await step.getByRole("button", { name: "Asked them" }).click();
    await expect(page.getByTestId("helping-with")).toContainText("Asked today");
    await expect(page.getByTestId("next-step-title")).not.toContainText("open to meeting");

    // Elsewhere they have since been introduced; the open tab still says "Asked them".
    const sql = e2eDb();
    await sql`update ask_candidates set state = 'introduced', introduced_at = now() where person_id = ${helperId}`;
    await sql.end();
    await stale.getByTestId("next-step").getByRole("button", { name: "Asked them" }).click();
    await expect(stale.getByTestId("deal-move-notice")).toHaveText(`${helper} was already at Introduced. Nothing changed.`);
    await expect(stale.getByTestId("helping-with")).toContainText("Introduced");
    await stale.close();
  });

  test("an ask nobody is on shows on This week and on the deal's row, both a tap from who might help", async ({ page }) => {
    const { company, companyId, founder } = await okapi();
    await seedAsk(companyId, "CFO", 20);
    const row = await thisWeekRow(page, founder);
    await expect(row.getByTestId("row-next-step")).toContainText(`Find someone for ${company}: CFO`);
    await expect(row.getByTestId("row-company")).toHaveText(`at ${company}`);
    await row.getByRole("link", { name: company }).click();
    await page.waitForURL(`**/companies/${companyId}#asks`);

    await page.goto("/deals");
    await page.getByTestId("deals-won").locator("summary").click();
    const deal = page.getByTestId("deal-row").filter({ hasText: company });
    await expect(deal.getByTestId("deal-asks")).toHaveText("1 ask open");
  });
});

test.describe("the portfolio tools on the guided ramp (PS-9)", () => {
  test.afterEach(() => setRamp({ level: 1, showAll: true }));

  test("below level 5 there is no entry and no control, and what is on file still shows; at level 5 both arrive", async ({ page }) => {
    const { company, companyId, helper, helperId } = await okapi();
    await seedCandidate(await seedAsk(companyId, "VP Sales", 20), helperId, "asked", 1);
    const nav = page.getByRole("navigation", { name: "Main" });

    await setRamp({ level: 4, showAll: false });
    await page.goto(`/companies/${companyId}`);
    await expect(nav.getByRole("link", { name: "Portfolio" })).toHaveCount(0);
    await expect(asks(page)).toContainText("VP Sales");
    await expect(asks(page).getByTestId("candidate")).toContainText(`${helper} · Asked yesterday`);
    await expect(asks(page).getByRole("button")).toHaveCount(0);
    await expect(asks(page).getByTestId("helpers")).toHaveCount(0);
    await page.goto("/portfolio");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Portfolio unlocks at level 5");
    const card = page.getByTestId("portfolio-company").filter({ hasText: company });
    await expect(card).toContainText("VP Sales");
    await expect(card.getByRole("button")).toHaveCount(0);

    await setRamp({ level: 5, showAll: false });
    await page.goto("/");
    await nav.getByRole("link", { name: "Portfolio" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Portfolio");
    await expect(card.getByRole("button", { name: "+ Ask" })).toBeVisible();
  });
});
