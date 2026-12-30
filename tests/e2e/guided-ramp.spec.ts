import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { E2E_USER } from "./global-setup";
import { logInteraction, uniq } from "./helpers";

/**
 * Spec 0003: a new owner sees a few actions, earns the next level, unlocks it,
 * and the new tools appear. The levels are an investor's (spec 0007 section 5).
 * The rest of the suite runs with every feature on.
 */

const db = () => postgres(process.env.TEST_DATABASE_URL ?? "postgres://rmos:rmos@localhost:5432/rmos_test", { max: 1 });

async function setRamp(state: { level: number; levelSeen: number; showAll: boolean }) {
  const sql = db();
  try {
    await sql`update user_settings set level = ${state.level}, level_seen = ${state.levelSeen}, show_all_features = ${state.showAll} where user_id = ${E2E_USER}`;
  } finally {
    await sql.end();
  }
}

/** Connect (or disconnect) a phone for the e2e owner, as the agent spec's binding flow would. */
async function setPhone(connected: boolean) {
  const sql = db();
  try {
    await sql`delete from channel_bindings where user_id = ${E2E_USER}`;
    if (connected) {
      await sql`insert into channel_bindings (user_id, provider, phone, verified_at) values (${E2E_USER}, 'sendblue', '+14155550188', now())`;
    }
  } finally {
    await sql.end();
  }
}

/** Add a person through the level-1 form: a name, their company and how often. */
async function addPerson(page: Page, name: string, company?: string) {
  await page.goto("/people/new");
  await expect(page.getByLabel("Email")).toHaveCount(0);
  await expect(page.getByLabel("Title")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Founder" })).toHaveCount(0);
  await page.getByLabel("Full name").fill(name);
  if (company) await page.getByLabel("Company").fill(company);
  await page.getByLabel("How often would you like to be in touch?").selectOption({ label: "Every 2 weeks" });
  await page.getByRole("button", { name: "Create person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}$/);
}

test.describe.configure({ mode: "serial" });

test.describe("guided ramp", () => {
  test.afterAll(async () => setRamp({ level: 1, levelSeen: 1, showAll: true }));

  test("level 1 is a few actions; meeting the goals unlocks Keep your word, one level at a time", async ({ page }) => {
    await setRamp({ level: 1, levelSeen: 1, showAll: false });
    await setPhone(false);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Import" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Filter by role" })).toHaveCount(0);
    await expect(page.getByTestId("progress-card")).toContainText("Level 1 of 6 · Your network");

    // Three people and three touchpoints (earlier tests may already have met the goals; this makes sure).
    for (let i = 0; i < 3; i++) {
      await addPerson(page, uniq("Ramp founder"));
      const dialog = page.getByRole("dialog");
      await page.getByRole("button", { name: "Log interaction" }).click();
      await expect(dialog.getByRole("textbox", { name: "Notes" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "+ Add follow-up" })).toHaveCount(0);
      await expect(dialog.getByLabel("Type").locator("option", { hasText: "Intro" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await logInteraction(page, { summary: "Caught up" });
    }

    await page.goto("/");
    await page.getByRole("button", { name: "Unlock Keep your word" }).click();
    const news = page.getByTestId("whats-new");
    await expect(news).toContainText("Level 2 unlocked");
    await expect(news).toContainText("Keep your word");
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(news).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Open follow-ups" })).toBeVisible();
    await expect(page.getByTestId("progress-card")).toContainText("Level 2 of 6");
  });

  test("VC-9: at level 1 there is no deal flow, and a company typed on a person is saved and shown", async ({ page }) => {
    await setRamp({ level: 1, levelSeen: 1, showAll: false });
    const name = uniq("Priya Shah");
    const company = uniq("Halcyon");
    await addPerson(page, name, company);
    const personUrl = page.url();
    await expect(page.getByRole("main")).toContainText(company);
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Deals" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Companies" })).toHaveCount(0);

    await page.goto("/people");
    await expect(page.getByTestId("person-row").filter({ hasText: name })).toContainText(company);
    await page.goto(`${personUrl}/edit`);
    await expect(page.getByLabel("Company")).toHaveValue(company);
  });

  test("with a phone connected, Settings stays reachable at level 1 so the agent can be paused", async ({ page }) => {
    await setRamp({ level: 1, levelSeen: 1, showAll: false });
    await setPhone(true);
    try {
      await page.goto("/");
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
      await expect(page.getByRole("heading", { name: "Assistant", exact: true, level: 2 })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Export" })).toHaveCount(0);
    } finally {
      await setPhone(false);
    }
  });

  test("skip ahead shows everything; Settings brings the guided ramp back", async ({ page }) => {
    await setRamp({ level: 1, levelSeen: 1, showAll: false });
    await page.goto("/");
    await page.getByRole("button", { name: "Skip ahead and show everything" }).click();
    await expect(page.getByRole("navigation", { name: "Filter by role" })).toBeVisible();
    await expect(page.getByTestId("progress-card")).toHaveCount(0);

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Back to the guided ramp" }).click();
    await expect(page.getByRole("button", { name: "Show everything now" })).toBeVisible();
    await page.goto("/");
    await expect(page.getByTestId("progress-card")).toContainText("Level 1 of 6");
  });

  test("GR-5: a promise and a reminder the agent saved before level 2 show, read-only", async ({ page }) => {
    await setRamp({ level: 1, levelSeen: 1, showAll: false });
    await addPerson(page, uniq("Agent saved"));
    const personId = page.url().split("/").pop()!;
    await logInteraction(page, { summary: "Coffee" });
    const promise = uniq("Send the memo");
    const reason = uniq("Ask about the fund");
    const sql = db();
    try {
      await sql`insert into follow_ups (user_id, interaction_id, description, due_at)
        select user_id, id, ${promise}, now() - interval '2 days' from interactions where person_id = ${personId}`;
      await sql`insert into reminders (user_id, person_id, reason, due_at) values (${E2E_USER}, ${personId}, ${reason}, now() + interval '3 days')`;
    } finally {
      await sql.end();
    }
    await page.reload();

    const timeline = page.getByTestId("timeline");
    await expect(timeline).toContainText(promise);
    await expect(timeline.getByRole("checkbox")).toHaveCount(0);
    const open = page.getByRole("region", { name: /Open follow-ups/ });
    await expect(open).toContainText(promise);
    await expect(open.getByRole("checkbox")).toHaveCount(0);
    const reminders = page.getByRole("region", { name: /Reminders/ });
    await expect(reminders).toContainText(reason);
    await expect(reminders.getByRole("button")).toHaveCount(0);
    const card = page.getByTestId("next-step");
    await expect(card.getByTestId("next-step-title")).toContainText(promise);
    await expect(card.getByRole("button", { name: "Mark done" })).toHaveCount(0);

    // This week shows the same data with the same rule: no checkbox, no reminder buttons.
    await page.goto("/");
    const homePromise = page.getByTestId("followup-list").getByRole("listitem").filter({ hasText: promise });
    await expect(homePromise).toBeVisible();
    await expect(homePromise.getByRole("checkbox")).toHaveCount(0);
    const homeReminder = page.getByRole("region", { name: "Reminders" }).getByRole("listitem").filter({ hasText: reason });
    await expect(homeReminder).toBeVisible();
    await expect(homeReminder.getByRole("button")).toHaveCount(0);
  });
});
