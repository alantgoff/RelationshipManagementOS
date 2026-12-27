import { expect, test } from "@playwright/test";
import { E2E_USER } from "./global-setup";
import { createPerson, e2eDb, seedPerson, uniq } from "./helpers";

/** Spec 0005: the owner's own log words the next step, suggests a schedule, dates a promise and sizes This week. */
test.describe("learned signals", () => {
  test("LS-4: a schedule read from the log is offered on the person's page and set in one tap", async ({ page }) => {
    const name = uniq("Rhea Rhythm");
    const id = await seedPerson({ name, recordAgeDays: 300, metDaysAgo: [244, 199, 154, 109, 64] });

    await page.goto(`/people/${id}`);
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toHaveText("Keep in touch every 6 weeks");
    await expect(card.getByTestId("next-step-why")).toHaveText("No schedule set; you two usually talk about every 6 weeks.");
    await expect(card.getByRole("button", { name: "Use every 6 weeks" })).toBeVisible();
    await expect(card.getByRole("link", { name: "or choose" })).toHaveAttribute("href", `/people/${id}/edit`);
    await expect(page.getByText(/· no cadence$/)).toBeVisible();

    // A schedule worth suggesting is not a reason to be on This week, in the list or under the fold.
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "This week" })).toBeVisible();
    await expect(page.getByTestId("attention-row").filter({ hasText: name })).toHaveCount(0);

    await page.goto(`/people/${id}`);
    await card.getByRole("button", { name: "Use every 6 weeks" }).click();
    await expect(page.getByText("every 45d")).toBeVisible();
    await expect(card.getByTestId("next-step-title")).toContainText("Reach out");
    await expect(card.getByTestId("next-step-why")).toHaveText("It's been about 2 months; you aim for every 45 days.");
    await expect(card.getByRole("button", { name: "Use every 6 weeks" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("every 45d")).toBeVisible();
  });

  test("a person slipping by their own rhythm is on This week, with why", async ({ page }) => {
    const name = uniq("Sol Slipping");
    await seedPerson({ name, recordAgeDays: 300, metDaysAgo: [155, 134, 113, 92, 71, 50] });

    await page.goto("/");
    const row = page.getByTestId("attention-list").getByTestId("attention-row").filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row.getByTestId("row-why")).toHaveText("You two usually talk about every 3 weeks.");
    await expect(row.getByRole("button", { name: "Log" })).toBeVisible();
  });

  test("a promise's date follows its words until the owner sets their own", async ({ page }) => {
    await createPerson(page, uniq("Dana Dates"));
    await page.getByRole("button", { name: "Log interaction" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "+ Add follow-up" }).click();
    const promise = dialog.getByLabel("Follow-up 1", { exact: true });
    const due = dialog.getByLabel("Follow-up 1 due date");
    const hint = dialog.getByTestId("due-hint");

    // The first Friday on or after today, on the browser's own calendar.
    const friday = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7));
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    });

    const tomorrow = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    });

    await promise.fill("Send the deck");
    await expect(due).toHaveValue("");
    await expect(hint).toHaveCount(0);
    await promise.fill("Send the deck Friday");
    await expect(due).toHaveValue(friday);
    await expect(hint).toHaveText(/^Due Fri, [A-Z][a-z]{2} \d{1,2} \(from 'Friday'\)$/);

    // The date follows the words while it is still the app's, and goes when they name no day.
    await promise.fill("Send the deck tomorrow");
    await expect(due).toHaveValue(tomorrow);
    await expect(hint).toHaveText(/\(from 'tomorrow'\)$/);
    await promise.fill("Send the deck");
    await expect(due).toHaveValue("");
    await expect(hint).toHaveCount(0);

    // Once the owner sets or clears the date, it is theirs.
    await promise.fill("Send the deck Friday");
    await due.fill("");
    await expect(hint).toHaveCount(0);
    await promise.fill("Send the deck by Friday, promise");
    await expect(due).toHaveValue("");
    await expect(hint).toHaveCount(0);
  });

  test("a promise's words are read from the day of the conversation, not the day it is logged", async ({ page }) => {
    await createPerson(page, uniq("Bea Backdated"));
    await page.getByRole("button", { name: "Log interaction" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "+ Add follow-up" }).click();
    await dialog.getByRole("button", { name: "+ Add follow-up" }).click();
    const read = { words: dialog.getByLabel("Follow-up 1", { exact: true }), due: dialog.getByLabel("Follow-up 1 due date") };
    const own = { words: dialog.getByLabel("Follow-up 2", { exact: true }), due: dialog.getByLabel("Follow-up 2 due date") };

    // A day on the browser's own calendar, counted from today.
    const day = (offset: number) =>
      page.evaluate((n) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        const pad = (x: number) => String(x).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }, offset);

    await read.words.fill("Send the deck tomorrow");
    await expect(read.due).toHaveValue(await day(1));
    await own.words.fill("Send the memo tomorrow");
    await own.due.fill(await day(5));

    // The coffee was twelve days ago: "tomorrow" was the day after it, and has passed.
    await dialog.getByLabel("Date", { exact: true }).fill(await day(-12));
    await expect(read.due).toHaveValue(await day(-11));
    await expect(dialog.getByTestId("due-hint")).toHaveText(/\(from 'tomorrow'\)$/);
    // A date the owner set is theirs, whatever day the conversation was.
    await expect(own.due).toHaveValue(await day(5));

    // Words typed afterwards are read from that day too.
    await read.words.fill("Send the deck in 3 days");
    await expect(read.due).toHaveValue(await day(-9));

    await dialog.getByLabel("Summary").fill("Coffee");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    // Saved as it was read: already overdue, which is true.
    await expect(page.getByTestId("next-step").getByTestId("next-step-why")).toHaveText("You promised this; it was due 9 days ago.");
  });
});

test.describe("first-day fold", () => {
  const names = Array.from({ length: 9 }, (_, i) => uniq(`Fold person ${i + 1}`));
  let parked: string[] = [];
  const seeded: string[] = [];

  // Everyone the other specs made steps aside (archived) so the list holds exactly these nine; afterAll puts them back.
  test.beforeAll(async () => {
    const sql = e2eDb();
    try {
      parked = (await sql<{ id: string }[]>`update people set archived_at = now() where user_id = ${E2E_USER} and archived_at is null returning id`).map((r) => r.id);
    } finally {
      await sql.end();
    }
    for (const name of names) seeded.push(await seedPerson({ name, cadenceDays: 30 }));
  });

  test.afterAll(async () => {
    const sql = e2eDb();
    try {
      if (seeded.length) await sql`delete from people where id in ${sql(seeded)}`;
      if (parked.length) await sql`update people set archived_at = null where id in ${sql(parked)}`;
    } finally {
      await sql.end();
    }
  });

  test("nine never-contacted people: five lead, four wait under a closed disclosure", async ({ page }) => {
    await page.goto("/");
    const leading = page.getByTestId("attention-list").getByTestId("attention-row");
    await expect(leading).toHaveCount(5);

    const fold = page.getByTestId("can-wait");
    await expect(fold.locator("summary")).toHaveText("4 people you haven't logged anything with yet");
    await expect(fold).toHaveJSProperty("open", false);
    const waiting = fold.getByTestId("attention-row");
    await expect(waiting).toHaveCount(4);
    await expect(waiting.first()).toBeHidden();

    await fold.locator("summary").click();
    await expect(fold).toHaveJSProperty("open", true);
    for (let i = 0; i < 4; i++) {
      await expect(waiting.nth(i)).toBeVisible();
      await expect(waiting.nth(i).getByRole("button", { name: "Log" })).toBeVisible();
    }

    // Each of the nine is listed once: five above, the other four below.
    const shown = [...(await leading.getByRole("link").allInnerTexts()), ...(await waiting.getByRole("link").allInnerTexts())];
    expect([...shown].sort()).toEqual([...names].sort());
  });
});
