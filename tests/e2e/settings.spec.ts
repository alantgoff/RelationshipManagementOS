import { expect, test } from "@playwright/test";
import { scrollsSideways } from "./helpers";

/**
 * Settings, Export: "everything you have entered" includes the companies and
 * their deals (spec 0007), so they have a download of their own beside the
 * people.
 */

test.describe("Settings, Export", () => {
  test("offers the companies as a CSV beside the people", async ({ page }) => {
    await page.goto("/settings");
    const section = page.getByRole("region", { name: "Export" });
    await expect(section).toContainText("Download everything you have entered.");
    await expect(section.getByRole("link")).toHaveText(["JSON", "People CSV", "Companies CSV"]);
    await expect(section.getByRole("link", { name: "JSON" })).toHaveAttribute("href", "/api/export?format=json");
    await expect(section.getByRole("link", { name: "People CSV" })).toHaveAttribute("href", "/api/export?format=csv");
    await expect(section.getByRole("link", { name: "Companies CSV" })).toHaveAttribute("href", "/api/export?format=companies-csv");
    // Three buttons still fit a phone: they wrap, so the last is whole on the screen and the page does not scroll sideways.
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByRole("link", { name: "Companies CSV" })).toBeInViewport({ ratio: 1 });
    expect(await scrollsSideways(page)).toBe(false);
  });
});
