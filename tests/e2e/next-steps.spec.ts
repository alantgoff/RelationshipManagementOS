import { expect, test } from "@playwright/test";
import { createPerson, isoDaysAgo, logInteraction, uniq } from "./helpers";

/** Spec 0004: each person page leads with the next step, why, and a one-tap action. */
test.describe("next step with each contact", () => {
  test("NS-2 end to end: an LP at First meeting gets the deck step, and one tap moves them to Data room", async ({ page }) => {
    const name = uniq("Nina LP");
    await createPerson(page, name, ["Prospective LP"]);
    await logInteraction(page, { summary: "First meeting at their office", date: isoDaysAgo(12) });
    await page.getByLabel("LP stage").selectOption("first_meeting");

    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText("Send the deck and offer data room access");
    await expect(card.getByTestId("next-step-why")).toHaveText("In your raise at First meeting; last touch 12 days ago. Next milestone: Data room.");
    await card.getByRole("button", { name: "Move to Data room" }).click();
    await expect(page.getByLabel("LP stage")).toHaveValue("data_room");
    await expect(card.getByTestId("next-step-title")).toContainText("Answer diligence questions and ask where they land");
  });

  test("NS-1 end to end: an overdue promise leads, and Mark done clears it", async ({ page }) => {
    const name = uniq("Omar Promise");
    await createPerson(page, name, ["Founder"]);
    await logInteraction(page, { summary: "Coffee", date: isoDaysAgo(9), followUps: [{ description: "Send the term sheet notes", due: isoDaysAgo(2) }] });
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText("Send the term sheet notes");
    await expect(card.getByTestId("next-step-why")).toHaveText("You promised this; it was due 2 days ago.");
    await card.getByRole("button", { name: "Mark done" }).click();
    await expect(card.getByTestId("next-step-title")).not.toContainText("Send the term sheet notes");
  });
});
