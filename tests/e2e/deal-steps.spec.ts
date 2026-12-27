import { expect, test } from "@playwright/test";
import { isoDaysAgo, seedCompany, seedPerson, uniq } from "./helpers";

/**
 * Spec 0007 section 3: a deal's step reads what the log really shows, and the
 * card offers the way out when talking to them is not what is left.
 */

test.describe("a deal's step on the founder's page", () => {
  test("a pass the founder already knows: one tap, and the step is gone for good", async ({ page }) => {
    const company = uniq("Driftwood");
    const founder = uniq("Dana Okoro");
    // The call that gave the pass was two days ago; the stage was recorded the day after.
    const companyId = await seedCompany({ name: company, stage: "passed", stageDaysAgo: 1 });
    const id = await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [2] });

    await page.goto(`/people/${id}`);
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText("Tell Dana it's a pass, and why");
    await expect(card.getByTestId("next-step-why")).toHaveText(`You passed on ${company} yesterday; nothing logged with them since.`);

    await card.getByRole("button", { name: "Already told them" }).click();
    await expect(page.getByText("it's a pass, and why")).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("it's a pass, and why")).toHaveCount(0);
    // The deal itself is untouched.
    await page.goto(`/companies/${companyId}`);
    await expect(page.getByTestId("deal-card").getByTestId("deal-stage")).toHaveText("Passed");
  });

  test("the same tap is on the company's own deal card, beside the step it answers", async ({ page }) => {
    const company = uniq("Tallow");
    const founder = uniq("Tess Marlow");
    const companyId = await seedCompany({ name: company, stage: "passed", stageDaysAgo: 3 });
    await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [6] });

    await page.goto(`/companies/${companyId}`);
    const next = page.getByTestId("deal-next");
    await expect(next).toContainText("Tell Tess it's a pass, and why");
    await next.getByRole("button", { name: "Already told them" }).click();
    await expect(next).not.toContainText("it's a pass, and why");
    await expect(next.getByRole("button", { name: "Already told them" })).toHaveCount(0);
    await expect(page.getByTestId("deal-card").getByTestId("deal-stage")).toHaveText("Passed");
  });

  test("Met goes by when they last spoke, and the decision is one link away", async ({ page }) => {
    const company = uniq("Zephyr");
    const founder = uniq("Zed Arnason");
    // The stage was recorded today for a call held eight days ago.
    const companyId = await seedCompany({ name: company, stage: "met", stageDaysAgo: 0 });
    const id = await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [8] });

    await page.goto(`/people/${id}`);
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText(`Decide on ${company}: a next meeting, or a clear pass`);
    await expect(card.getByTestId("next-step-why")).toHaveText("It's been 8 days since you last spoke.");
    await card.getByRole("link", { name: `Open ${company}'s deal` }).click();
    await expect(page).toHaveURL(new RegExp(`/companies/${companyId}$`));
    await expect(page.getByTestId("deal-card").getByTestId("deal-stage")).toHaveText("Met");
  });

  test("a check-back that has been made stops being urgent and becomes the decision", async ({ page }) => {
    const company = uniq("Quillon");
    const founder = uniq("Quinn Adeyemi");
    // The day to check back was two days ago; the call was yesterday.
    const companyId = await seedCompany({ name: company, stage: "tracking", stageDaysAgo: 80, revisitOn: isoDaysAgo(2) });
    const id = await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [1] });

    await page.goto(`/people/${id}`);
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText(`Decide on ${company}: back in the pipeline, a new day, or a pass`);
    await expect(card.getByTestId("next-step-title")).not.toContainText("Now");
    await expect(card.getByTestId("next-step-why")).toHaveText("You checked back yesterday.");
    await expect(card.getByRole("link", { name: `Open ${company}'s deal` })).toHaveAttribute("href", `/companies/${companyId}`);

    // The Deals page no longer lists it as waiting on the owner.
    await page.goto("/deals");
    await expect(page.getByTestId("deal-row").filter({ hasText: company }).getByTestId("deal-next")).toContainText("Decide on");
  });
});
