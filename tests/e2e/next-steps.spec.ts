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
    // The same promise in the timeline follows, without a reload.
    await expect(page.getByTestId("timeline").getByRole("checkbox")).toBeChecked();
  });

  test("a stale Move tap does nothing: an LP committed from another tab stays committed", async ({ page, context }) => {
    const name = uniq("Stale LP");
    await createPerson(page, name, ["Prospective LP"]);
    await logInteraction(page, { summary: "First meeting", date: isoDaysAgo(12) });
    await page.getByLabel("LP stage").selectOption("first_meeting");
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText("Send the deck and offer data room access");

    const other = await context.newPage();
    await other.goto(page.url());
    await other.getByLabel("LP stage").selectOption("committed");
    await expect(other.getByText("Committed LP", { exact: true })).toBeVisible();
    await other.close();

    await card.getByRole("button", { name: "Move to Data room" }).click();
    await expect(page.getByLabel("LP stage")).toHaveValue("committed");
    await page.reload();
    await expect(page.getByLabel("LP stage")).toHaveValue("committed");
  });

  test("the card's Log it dialog works alongside the header's (labels are its own)", async ({ page }) => {
    const name = uniq("Lena LP");
    await createPerson(page, name, ["Prospective LP"]);
    await page.getByLabel("LP stage").selectOption("first_meeting");
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText("Send the deck and offer data room access");
    await card.getByRole("button", { name: "Log it", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Summary").fill("Sent the deck");
    await dialog.getByLabel("Type").selectOption("email");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("timeline-item").filter({ hasText: "Sent the deck" })).toContainText("Email");
  });
});

test.describe("log dialog on a phone", () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test("a follow-up row gives the promise the full width; its date and remove go below", async ({ page }) => {
    await createPerson(page, uniq("Narrow"));
    await page.getByRole("button", { name: "Log interaction" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "+ Add follow-up" }).click();
    const promise = await dialog.getByLabel("Follow-up 1", { exact: true }).boundingBox();
    const due = await dialog.getByLabel("Follow-up 1 due date").boundingBox();
    expect(promise!.width).toBeGreaterThan(200);
    expect(due!.y).toBeGreaterThan(promise!.y + promise!.height - 1);
  });
});
