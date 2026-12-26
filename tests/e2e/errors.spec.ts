import { expect, test } from "@playwright/test";
import { seedCompany, uniq } from "./helpers";

/**
 * A production build strips the message from an error a server action throws.
 * The suite runs against a production build, so these pin that a refusal
 * still reaches the owner in the server's own words.
 */

test.describe("when the server refuses", () => {
  test("a form says why, in words", async ({ page }) => {
    const name = uniq("Halcyon");
    await page.goto("/companies/new");
    await page.getByLabel("Name").fill(name);
    // The name is taken after the form opened (another tab, the assistant): only the server can know.
    await seedCompany({ name });
    await page.getByRole("button", { name: "Create company" }).click();
    await expect(page.getByRole("form", { name: "New company" }).getByRole("alert")).toHaveText(`You already have a company called ${name}.`);
    // Nothing was lost: the form is still there with what was typed.
    await expect(page.getByLabel("Name")).toHaveValue(name);
  });

  test("a control with no room for a message says why at the foot of the page", async ({ page }) => {
    await page.goto("/settings");
    await page.getByLabel("Timezone").fill("Mars/Olympus");
    await page.getByRole("button", { name: "Save settings" }).click();
    const toast = page.getByTestId("action-error");
    await expect(toast).toContainText("Unknown timezone; use an IANA name like America/New_York");
    await toast.getByRole("button", { name: "Dismiss" }).click();
    await expect(toast).toHaveCount(0);
  });

  test("the message at the foot of the page goes once the corrected save succeeds", async ({ page }) => {
    await page.goto("/settings");
    const zone = page.getByLabel("Timezone");
    const stored = await zone.inputValue();
    await zone.fill("America/New York");
    await page.getByRole("button", { name: "Save settings" }).click();
    const toast = page.getByTestId("action-error");
    await expect(toast).toContainText("Unknown timezone; use an IANA name like America/New_York");

    // Corrected (back to the zone on file, so the rest of the suite's days are unchanged) and saved.
    await zone.fill(stored);
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(toast).toHaveCount(0);
    // It does not come back on the next page either.
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Deals" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Deals" })).toBeVisible();
    await expect(toast).toHaveCount(0);
  });

  test("an empty timezone is refused in plain words", async ({ page }) => {
    await page.goto("/settings");
    await page.getByLabel("Timezone").fill("");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByTestId("action-error")).toContainText("Enter a timezone, like America/New_York");
  });
});
