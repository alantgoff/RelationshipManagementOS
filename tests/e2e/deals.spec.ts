import { expect, test, type Page } from "@playwright/test";
import { clearDeals, e2eDb, isoDaysFromNow, scrollsSideways, seedCompany, seedPerson, setRamp, uniq } from "./helpers";

/**
 * Spec 0007: companies are records of their own, a startup's deal moves
 * through a pipeline, and the Deals page is where the owner works it. The
 * suite's owner sees every feature unless a test sets a level.
 */

const stageSection = (page: Page, stage: string) => page.getByTestId(`deals-${stage}`);
const dealRow = (page: Page, company: string) => page.getByTestId("deal-row").filter({ hasText: company });
/** A YYYY-MM-DD day as the app writes it: "Mar 3". */
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** This week's row for a person, wherever the list put them: under "can wait" when the week is full. */
async function thisWeekRow(page: Page, name: string) {
  await page.goto("/");
  const canWait = page.getByTestId("can-wait");
  if (await canWait.count()) await canWait.locator("summary").click();
  return page.getByTestId("attention-row").filter({ hasText: name });
}

test.describe("the Deals page", () => {
  test("VC-6: every open deal sits under its stage, and the Monday notes name exactly what came in and what moved", async ({ page, context }) => {
    await clearDeals();
    const paul = uniq("Paul Chen");
    const paulId = await seedPerson({ name: paul, roles: ["deal_source"] });
    const fresh = uniq("Halcyon");
    const bare = uniq("Juniper");
    const moved = uniq("Fieldnote");
    const waiting = uniq("Tessera");
    const parked = uniq("Orchard");
    const invested = uniq("Quill");
    const checkBack = isoDaysFromNow(30);

    const freshId = await seedCompany({ name: fresh, round: "seed", sector: "Robotics", stage: "new", stageDaysAgo: 2, sourcePersonId: paulId });
    const priya = uniq("Priya Shah");
    await seedPerson({ name: priya, roles: ["founder"], company: { id: freshId, name: fresh } });
    const bareId = await seedCompany({ name: bare, stage: "new" });
    const movedId = await seedCompany({ name: moved, sector: "Dev tools", stage: "diligence", stageDaysAgo: 3 });
    await seedPerson({ name: uniq("Jonas Weber"), roles: ["founder"], company: { id: movedId, name: moved }, metDaysAgo: [1] });
    const waitingId = await seedCompany({ name: waiting, round: "series_a", stage: "met", stageDaysAgo: 20 });
    await seedPerson({ name: uniq("Aiko Tanaka"), roles: ["founder"], company: { id: waitingId, name: waiting }, metDaysAgo: [20] });
    const parkedId = await seedCompany({ name: parked, stage: "tracking", stageDaysAgo: 40, revisitOn: checkBack });
    await seedPerson({ name: uniq("Tomas Rey"), roles: ["founder"], company: { id: parkedId, name: parked }, metDaysAgo: [40] });
    const investedId = await seedCompany({ name: invested, kind: "portfolio", stage: "won", stageDaysAgo: 40 });
    await seedPerson({ name: uniq("Maya Lindqvist"), roles: ["founder"], company: { id: investedId, name: invested }, metDaysAgo: [40] });

    await page.goto("/deals");
    await expect(page.getByRole("heading", { level: 1, name: "Deals" })).toBeVisible();

    // The pipeline in stage order: every open stage shows, with what is in it.
    await expect(stageSection(page, "new").getByTestId("deal-row")).toHaveCount(2);
    const freshRow = dealRow(page, fresh);
    await expect(freshRow).toContainText("Seed · Robotics");
    await expect(freshRow).toContainText("New for 2 days");
    await expect(freshRow.getByRole("link", { name: priya })).toBeVisible();
    await expect(freshRow.getByRole("link", { name: paul })).toBeVisible();
    await expect(freshRow.getByTestId("deal-next")).toContainText(`Take ${paul.split(" ")[0]}'s intro to ${fresh}`);
    await expect(freshRow.getByRole("link", { name: fresh })).toHaveAttribute("href", `/companies/${freshId}`);

    // A company with nobody attached asks for who the owner is talking to, and says nothing more.
    const bareRow = dealRow(page, bare);
    await expect(bareRow.getByRole("link", { name: "Add who you're talking to" })).toHaveAttribute("href", `/companies/${bareId}/people/new`);
    await expect(bareRow.getByTestId("deal-next")).toHaveCount(0);

    await expect(stageSection(page, "met").getByTestId("deal-row")).toHaveCount(1);
    await expect(dealRow(page, waiting)).toContainText("Met for 20 days");
    await expect(dealRow(page, waiting).getByTestId("deal-next")).toContainText(`Decide on ${waiting}: a next meeting, or a clear pass`);
    await expect(stageSection(page, "diligence").getByTestId("deal-row")).toHaveCount(1);
    await expect(stageSection(page, "diligence")).toContainText(moved);
    await expect(stageSection(page, "partner_meeting")).toContainText("Partner meeting (0)");
    await expect(stageSection(page, "term_sheet")).toContainText("Term sheet (0)");
    await expect(stageSection(page, "tracking").getByTestId("deal-row")).toContainText(`Check back ${shortDay(checkBack)}`);

    // What is settled is there, folded away.
    const settled = stageSection(page, "won");
    await expect(settled.getByRole("link", { name: invested })).toBeHidden();
    await settled.locator("summary").click();
    await expect(settled.getByRole("link", { name: invested })).toBeVisible();
    await expect(stageSection(page, "passed")).toHaveCount(0);

    // The Monday notes: exactly what came in and what moved in the last seven days, and what is waiting on the owner.
    const notes = (await page.getByTestId("deal-flow-notes").textContent()) ?? "";
    const listed = (title: string) => new RegExp(`^${title} \\(\\d+\\)\\n((?:- .*\\n?)+)`, "m").exec(notes)?.[1].trim().split("\n") ?? [];
    expect(notes).toMatch(/^Deal flow, week of [A-Z][a-z]{2} \d{1,2}\n/);
    expect(listed("New")).toEqual([`- ${fresh} · Seed · Robotics, from ${paul}`, `- ${bare}`]);
    expect(listed("Moved")).toEqual([`- ${moved} → Diligence`]);
    expect(listed("Waiting on me")).toEqual([
      `- Take ${paul.split(" ")[0]}'s intro to ${fresh}`,
      `- Decide on ${waiting}: a next meeting, or a clear pass`,
    ]);

    // One tap copies them.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(notes);

    // Filters narrow the pipeline, not the notes.
    await page.getByLabel("Round").selectOption("seed");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/round=seed/);
    await expect(page.getByTestId("deal-row")).toHaveCount(1);
    await expect(dealRow(page, fresh)).toBeVisible();
    await expect(page.getByTestId("deal-flow-notes")).toContainText(moved);
    await page.getByLabel("Sector").selectOption("Dev tools");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("deals-no-match")).toBeVisible();
    await page.getByRole("link", { name: "Clear" }).click();
    await expect(page.getByTestId("deal-row")).toHaveCount(6);
  });

  test("an investor's first visit says how the pipeline works and where to start", async ({ page }) => {
    await clearDeals();
    await page.goto("/deals");
    const empty = page.getByTestId("deals-empty");
    await expect(empty).toContainText("It starts at New.");
    await expect(page.getByTestId("deal-flow-notes")).toHaveCount(0);
    await empty.getByRole("link", { name: "Add your first company" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "New company" })).toBeVisible();
  });

  test("one tap on the board moves a deal to the next stage", async ({ page }) => {
    const company = uniq("Brightwater");
    const companyId = await seedCompany({ name: company, stage: "met", stageDaysAgo: 8 });
    await seedPerson({ name: uniq("Elena Marsh"), roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [8] });

    await page.goto("/deals");
    await expect(stageSection(page, "met")).toContainText(company);
    await dealRow(page, company).getByRole("button", { name: `Move to Diligence for ${company}` }).click();
    await expect(stageSection(page, "diligence")).toContainText(company);
    await expect(stageSection(page, "met")).not.toContainText(company);
    await expect(dealRow(page, company)).toContainText("Diligence since today");
    await expect(dealRow(page, company).getByRole("button", { name: `Move to Partner meeting for ${company}` })).toBeVisible();
  });

  test("a stale tap on the board changes nothing and says so", async ({ page, context }) => {
    const company = uniq("Kestrel");
    const companyId = await seedCompany({ name: company, stage: "diligence", stageDaysAgo: 5 });
    await page.goto("/deals");
    await expect(stageSection(page, "diligence")).toContainText(company);

    // In another tab the owner passes on it.
    const other = await context.newPage();
    await other.goto(`/companies/${companyId}`);
    await other.getByLabel("Deal stage").selectOption("passed");
    await expect(other.getByLabel("Why you passed")).toBeVisible();
    await other.close();

    await dealRow(page, company).getByRole("button", { name: `Move to Partner meeting for ${company}` }).click();
    await expect(page.getByTestId("deal-move-notice")).toHaveText(`${company} had already moved to Passed. Nothing changed.`);
    await expect(stageSection(page, "diligence")).not.toContainText(company);
    await page.goto(`/companies/${companyId}`);
    await expect(page.getByLabel("Deal stage")).toHaveValue("passed");
  });
});

test.describe("a deal's next step", () => {
  test("This week names the company, and one tap moves the deal the log has outrun", async ({ page }) => {
    const company = uniq("Lumen");
    const founder = uniq("Marco Diaz");
    const companyId = await seedCompany({ name: company, stage: "new", stageDaysAgo: 3 });
    await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [1] });

    const row = await thisWeekRow(page, founder);
    await expect(row.getByTestId("row-company")).toHaveText(`at ${company}`);
    await expect(row.getByTestId("row-company").getByRole("link")).toHaveAttribute("href", `/companies/${companyId}`);
    await expect(row.getByTestId("row-next-step")).toHaveText(`Next: Move ${company} to Met`);
    await row.getByRole("button", { name: `Move ${company} to Met` }).click();
    // At Met for a day there is nothing urgent to do, so the founder leaves the list.
    await expect(row).toHaveCount(0);

    await page.goto(`/companies/${companyId}`);
    await expect(page.getByLabel("Deal stage")).toHaveValue("met");
    await expect(page.getByTestId("deal-card")).toContainText("since today");
  });

  test("a stale tap on This week changes nothing and says so", async ({ page, context }) => {
    const company = uniq("Mosaic");
    const founder = uniq("Ines Carvalho");
    const companyId = await seedCompany({ name: company, stage: "new", stageDaysAgo: 3 });
    await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [1] });
    const row = await thisWeekRow(page, founder);
    await expect(row.getByRole("button", { name: `Move ${company} to Met` })).toBeVisible();

    const other = await context.newPage();
    await other.goto(`/companies/${companyId}`);
    await other.getByLabel("Deal stage").selectOption("diligence");
    await expect(other.getByTestId("deal-stage")).toHaveText("Diligence");
    await other.close();

    await row.getByRole("button", { name: `Move ${company} to Met` }).click();
    await expect(page.getByTestId("deal-move-notice")).toHaveText(`${company} had already moved to Diligence. Nothing changed.`);
    await page.goto(`/companies/${companyId}`);
    await expect(page.getByLabel("Deal stage")).toHaveValue("diligence");
  });

  test("whoever sent a deal is on This week once it moves, named with the company they sent", async ({ page }) => {
    const source = uniq("Dana Whitfield");
    const company = uniq("Parallel");
    const sourceId = await seedPerson({ name: source, roles: ["deal_source"], metDaysAgo: [30] });
    const companyId = await seedCompany({ name: company, stage: "diligence", stageDaysAgo: 2, sourcePersonId: sourceId });
    await seedPerson({ name: uniq("Dev Anand"), roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [2] });

    const row = await thisWeekRow(page, source);
    await expect(row.getByTestId("row-company")).toHaveText(`sent you ${company}`);
    await expect(row.getByTestId("row-next-step")).toHaveText(`Next: Tell ${source.split(" ")[0]} how it's going with ${company}`);
    await expect(row.getByRole("button", { name: /^Move / })).toHaveCount(0);
  });
});

test.describe("the stage picker and the keyboard", () => {
  /** A deal as the database holds it. */
  async function onFile(companyId: string) {
    const sql = e2eDb();
    try {
      const [row] = await sql<{ stage: string; checkBack: Date | null }[]>`select deal_stage as stage, revisit_on as "checkBack" from companies where id = ${companyId}`;
      return row;
    } finally {
      await sql.end();
    }
  }
  /** Every server action the page sends from here on. */
  function watchSaves(page: Page): string[] {
    const saves: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"]) saves.push(r.url());
    });
    return saves;
  }

  test("arrowing through the stages saves only the one Enter lands on, and the picker keeps focus", async ({ page }) => {
    const company = uniq("Halcyon");
    const companyId = await seedCompany({ name: company, stage: "term_sheet", stageDaysAgo: 4 });
    await page.goto(`/companies/${companyId}`);
    const picker = page.getByLabel("Deal stage");
    await expect(picker).toHaveValue("term_sheet");
    const saves = watchSaves(page);
    await picker.focus();

    // Down twice: through Tracking to Invested. Nothing is written on the way, least of all a check-back date.
    await page.keyboard.press("ArrowDown");
    await expect(picker).toHaveValue("tracking");
    await page.keyboard.press("ArrowDown");
    await expect(picker).toHaveValue("won");
    await expect(picker).toBeFocused();
    await expect(page.getByTestId("deal-stage-hint")).toHaveText("Press Enter to save");
    await expect(page.getByTestId("deal-stage")).toHaveText("Term sheet");
    expect(saves).toHaveLength(0);
    expect(await onFile(companyId)).toEqual({ stage: "term_sheet", checkBack: null });

    await page.keyboard.press("Enter");
    await expect(page.getByTestId("deal-stage")).toHaveText("Invested");
    await expect(page.getByTestId("deal-stage-hint")).toHaveText("");
    await expect(picker).toBeFocused();
    await expect(picker).toHaveValue("won");
    expect(saves).toHaveLength(1);
    expect(await onFile(companyId)).toEqual({ stage: "won", checkBack: null });

    await page.reload();
    await expect(page.getByLabel("Deal stage")).toHaveValue("won");
    await expect(page.getByTestId("deal-stage")).toHaveText("Invested");
  });

  test("a stage reached with the keyboard is saved when focus leaves the picker", async ({ page }) => {
    const company = uniq("Juniper");
    const companyId = await seedCompany({ name: company, stage: "new", stageDaysAgo: 2 });
    await page.goto(`/companies/${companyId}`);
    const picker = page.getByLabel("Deal stage");
    await expect(picker).toHaveValue("new");
    const saves = watchSaves(page);
    await picker.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(picker).toHaveValue("diligence");
    expect(await onFile(companyId)).toEqual({ stage: "new", checkBack: null });

    await page.keyboard.press("Tab");
    await expect(page.getByTestId("deal-stage")).toHaveText("Diligence");
    expect(saves).toHaveLength(1);
    expect(await onFile(companyId)).toEqual({ stage: "diligence", checkBack: null });
  });

  test("who sent it: a keyboard choice is held too, and nobody at the company is offered", async ({ page }) => {
    const company = uniq("Maple");
    const founder = uniq("Mona Adler");
    const first = uniq("Aaron Aardvark");
    const companyId = await seedCompany({ name: company, stage: "met", stageDaysAgo: 2 });
    await seedPerson({ name: founder, roles: ["founder"], company: { id: companyId, name: company } });
    const firstId = await seedPerson({ name: first, roles: ["deal_source"] });
    await page.goto(`/companies/${companyId}`);
    const picker = page.getByLabel("Who sent it");
    // Whoever sent a deal is never someone at the company itself.
    await expect(picker.locator("option", { hasText: first })).toHaveCount(1);
    await expect(picker.locator("option", { hasText: founder })).toHaveCount(0);

    const saves = watchSaves(page);
    await picker.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("deal-source-hint")).toHaveText("Press Enter to save");
    expect(saves).toHaveLength(0);
    await picker.selectOption(firstId);
    await expect(page.getByTestId("deal-source-hint")).toHaveText("");
    await expect(picker).toHaveValue(firstId);
    expect(saves).toHaveLength(1);
    await page.reload();
    await expect(page.getByLabel("Who sent it")).toHaveValue(firstId);
  });

  test("an LP's stage: arrowing past Committed writes nothing, least of all the committed role", async ({ page }) => {
    const lp = uniq("Greta Lindqvist");
    const id = await seedPerson({ name: lp, roles: ["prospective_lp"] });
    const sql = e2eDb();
    try {
      await sql`update people set lp_stage = 'data_room', lp_stage_since = now() where id = ${id}`;
      await page.goto(`/people/${id}`);
      const picker = page.getByLabel("LP stage");
      await expect(picker).toHaveValue("data_room");
      const saves = watchSaves(page);
      await picker.focus();
      // Down three: Soft commit, Committed, Passed.
      for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
      await expect(picker).toHaveValue("passed");
      await expect(page.getByTestId("lp-stage-hint")).toHaveText("Press Enter to save");
      expect(saves).toHaveLength(0);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("lp-stage-hint")).toHaveText("");
      await expect(picker).toBeFocused();
      expect(saves).toHaveLength(1);
      // The save is on its way when the hint clears: wait for it to land.
      const onFile = async () => (await sql<{ stage: string; roles: string }[]>`select lp_stage as stage, roles::text as roles from people where id = ${id}`)[0];
      await expect.poll(onFile).toEqual({ stage: "passed", roles: "{prospective_lp}" });
      expect(saves).toHaveLength(1);
    } finally {
      await sql.end();
    }
  });

  test("a button does what it said when it was pressed, though the picker beside it saved in between", async ({ page }) => {
    const company = uniq("Pressed");
    const id = await seedCompany({ name: company, stage: "partner_meeting", stageDaysAgo: 3 });
    await page.goto(`/companies/${id}`);
    await page.getByLabel("Deal stage").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("deal-stage-hint")).toHaveText("Press Enter to save");
    const button = page.getByTestId("deal-card").getByRole("button", { name: /^Move to/ });
    await expect(button).toContainText("Move to Term sheet");
    // Pressing leaves the picker, which saves Term sheet; the button has moved on to Invested before the finger lifts.
    const at = (await button.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await expect(button).toContainText("Move to Invested");
    await page.mouse.up();
    const sql = e2eDb();
    try {
      // The click's own request has gone out and come back once the button takes taps again.
      await page.waitForLoadState("networkidle");
      await expect(button).toBeEnabled();
      const [row] = await sql`select deal_stage, kind from companies where id = ${id}`;
      expect(row).toEqual({ deal_stage: "term_sheet", kind: "startup" });
    } finally {
      await sql.end();
    }
    await expect(page.getByTestId("deal-stage")).toHaveText("Term sheet");
    await expect(page.getByTestId("deal-move-notice")).toBeEmpty();
    // Tapped again, now that it says so, it moves the deal on.
    await button.click();
    await expect(page.getByTestId("deal-stage")).toHaveText("Invested");
  });

  test("a stage picked without the keyboard is saved at once", async ({ page }) => {
    const company = uniq("Tessera");
    const companyId = await seedCompany({ name: company, stage: "met", stageDaysAgo: 2 });
    await page.goto(`/companies/${companyId}`);
    const saves = watchSaves(page);
    await page.getByLabel("Deal stage").selectOption("partner_meeting");
    await expect(page.getByTestId("deal-stage")).toHaveText("Partner meeting");
    await expect(page.getByTestId("deal-stage-hint")).toHaveText("");
    expect(saves).toHaveLength(1);
  });
});

test.describe("deal flow and the guided ramp", () => {
  test.afterAll(async () => setRamp({ level: 1, showAll: true }));

  test("VC-9: at level 1 there is no Deals or Companies entry and no deal control, yet a company typed on a person is saved, shown and linked", async ({ page }) => {
    // A deal that exists before the tools do: the log has outrun it, which at level 3 is a one-tap move.
    const dealCompany = uniq("Halcyon");
    const dealFounder = uniq("Priya Shah");
    const dealCompanyId = await seedCompany({ name: dealCompany, stage: "new", stageDaysAgo: 3 });
    const dealFounderId = await seedPerson({ name: dealFounder, cadenceDays: 30, company: { id: dealCompanyId, name: dealCompany }, metDaysAgo: [40] });
    await setRamp({ level: 1, showAll: false });

    const name = uniq("Noah Okafor");
    const company = uniq("Kestrel AI");
    await page.goto("/people/new");
    await page.getByLabel("Full name").fill(name);
    await page.getByLabel("Company").fill(company);
    await page.getByRole("button", { name: "Create person" }).click();
    await page.waitForURL(/\/people\/[0-9a-f-]{36}$/);

    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Deals" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Companies" })).toHaveCount(0);

    // Saved, shown and linked: the name opens the company, which lists the person.
    await expect(page.getByTestId("person-company")).toHaveText(company);
    await page.getByTestId("person-company").click();
    await page.waitForURL(/\/companies\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);
    await expect(page.getByTestId("company-person")).toContainText(name);
    await expect(page.getByTestId("deal-card")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start a deal" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Archive" })).toHaveCount(0);
    await page.goto("/people");
    await page.getByTestId("person-row").filter({ hasText: name }).getByRole("link", { name: company }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(company);

    // Data always shows: a deal that exists reads, with nothing to move it.
    await page.goto(`/companies/${dealCompanyId}`);
    await expect(page.getByTestId("deal-stage")).toHaveText("New");
    await expect(page.getByLabel("Deal stage")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove from deal flow" })).toHaveCount(0);
    await page.goto(`/people/${dealFounderId}`);
    await expect(page.getByTestId("person-deal-stage")).toHaveText("Deal: New");
    await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
    const row = await thisWeekRow(page, dealFounder);
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: /^Move / })).toHaveCount(0);

    // The routes stay reachable and say when the tools arrive.
    await page.goto("/deals");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deal flow unlocks at level 3");
    await expect(dealRow(page, dealCompany)).toBeVisible();
    await expect(page.getByRole("link", { name: "+ New company" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(page.getByTestId("deal-flow-notes")).toHaveCount(0);
    await page.goto("/companies/new");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deal flow unlocks at level 3");
    await expect(page.getByRole("button", { name: "Create company" })).toHaveCount(0);
    await page.goto(`/companies/${dealCompanyId}/edit`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deal flow unlocks at level 3");
    await page.goto("/companies");
    await expect(page.getByTestId("company-row").filter({ hasText: company })).toBeVisible();
    await expect(page.getByRole("link", { name: "+ New company" })).toHaveCount(0);
    await expect(page.getByLabel("Search")).toHaveCount(0);
  });

  test("at level 3 the Deals and Companies entries are in the menu", async ({ page }) => {
    await setRamp({ level: 3, showAll: false });
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "Deals" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Deals" })).toBeVisible();
    await expect(page.getByRole("link", { name: "+ New company" })).toBeVisible();
    await nav.getByRole("link", { name: "Companies" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Companies");
    await expect(page.getByLabel("Search")).toBeVisible();
  });
});

test.describe("deal flow on a phone", () => {
  test.afterAll(async () => setRamp({ level: 1, showAll: true }));

  test("Deals, Companies and a company page never scroll sideways", async ({ page }) => {
    const company = uniq("Extraordinarily Long Company Name Holdings International");
    const sender = await seedPerson({ name: uniq("Bartholomew Featherstonehaugh-Montgomery"), roles: ["deal_source"] });
    const companyId = await seedCompany({ name: company, round: "series_a", sector: "Vertical software for logistics", stage: "partner_meeting", stageDaysAgo: 12, sourcePersonId: sender });
    await seedPerson({ name: uniq("Maximilian Alexander von Hohenberg"), roles: ["founder"], company: { id: companyId, name: company }, metDaysAgo: [12, 4] });

    for (const path of ["/deals", "/companies", `/companies/${companyId}`, `/companies/${companyId}/edit`, "/companies/new", "/"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await scrollsSideways(page), `${path} scrolls sideways`).toBe(false);
    }
  });

  test("at level 6 every entry in the menu shows without scrolling, Settings included", async ({ page }) => {
    await setRamp({ level: 6, showAll: false });
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const width of [360, 375, 390, 414]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      const links = nav.getByRole("link");
      await expect(links).toHaveText(["Relationship OS", "This week", "Deals", "People", "Companies", "Import", "Settings"]);
      // Nothing is off the edge of the menu or cut by it: each entry is whole on the screen as the page opens.
      for (const link of await links.all()) await expect(link, `${await link.textContent()} at ${width}px`).toBeInViewport({ ratio: 1 });
      expect(await scrollsSideways(page), `the page scrolls sideways at ${width}px`).toBe(false);
    }
  });
});
