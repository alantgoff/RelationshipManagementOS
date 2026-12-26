import { expect, test, type Page } from "@playwright/test";
import { E2E_USER } from "./global-setup";
import { e2eDb, scrollsSideways, seedCompany, seedPerson, setRamp } from "./helpers";

/**
 * Say it in a sentence (spec 0006): the box on This week and on a person's
 * page. SS-14 runs the agreed company and deal examples as written, so while
 * this file runs only its own people are unarchived: "Paul" is one person.
 */

const COMPANIES = ["Halcyon", "Petrel Freight", "Quillbase", "Corvid Security", "Marlow Health", "Acme", "Tidewell", "Benchmark", "Alder Fund"];
const PEOPLE = ["Paul Osei", "Dana Ruiz", "Priya Shah", "Priya Nair", "Jane Kim", "Ravi Menon", "Maya Lind"];
let parked: string[] = [];
let dana = "";

async function withDb<T>(work: (sql: ReturnType<typeof e2eDb>) => Promise<T>): Promise<T> {
  const sql = e2eDb();
  try {
    return await work(sql);
  } finally {
    await sql.end();
  }
}
const removeOwn = () =>
  withDb(async (sql) => {
    await sql`delete from people where user_id = ${E2E_USER} and full_name in ${sql(PEOPLE)}`;
    await sql`delete from companies where user_id = ${E2E_USER} and name in ${sql(COMPANIES)}`;
  });
const company = (name: string) => withDb(async (sql) => (await sql`select * from companies where user_id = ${E2E_USER} and name = ${name}`)[0]);
/** Everything a sentence can write, so Undo can be shown to put all of it back. */
const everything = () =>
  withDb(async (sql) => ({
    people: await sql`select id, full_name, company_id, cadence_days, roles from people where user_id = ${E2E_USER} and archived_at is null order by id`,
    companies: await sql`select id, name, kind, round, sector, raising_usd, deal_stage, deal_stage_since, revisit_on, revisit_set_at, kind_before_won, pass_reason, pass_told_at, source_person_id from companies where user_id = ${E2E_USER} order by id`,
    log: await sql`select id from interactions where user_id = ${E2E_USER} order by id`,
    promises: await sql`select id, completed_at from follow_ups where user_id = ${E2E_USER} order by id`,
    reminders: await sql`select id, completed_at from reminders where user_id = ${E2E_USER} order by id`,
  }));

const box = (page: Page) => page.getByTestId("capture");
const save = (page: Page) => box(page).getByRole("button", { name: "Save" });
async function say(page: Page, sentence: string, path = "/") {
  await page.goto(path);
  const field = box(page).getByRole("textbox").first();
  await field.fill(sentence);
  await field.press("Enter");
}
const lines = (page: Page) => page.getByTestId("capture-line");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await removeOwn();
  parked = await withDb(async (sql) => (await sql<{ id: string }[]>`update people set archived_at = now() where user_id = ${E2E_USER} and archived_at is null returning id`).map((r) => r.id));
  const fund = await seedCompany({ name: "Alder Fund", kind: "investor" });
  await seedPerson({ name: "Paul Osei", company: { id: fund, name: "Alder Fund" } });
  dana = await seedPerson({ name: "Dana Ruiz" });
  await seedPerson({ name: "Priya Shah" });
  await seedPerson({ name: "Priya Nair" });
  await seedCompany({ name: "Halcyon", stage: "met", stageDaysAgo: 12 });
  await seedCompany({ name: "Petrel Freight", stage: "met", stageDaysAgo: 12 });
  await seedCompany({ name: "Quillbase", stage: "new", stageDaysAgo: 5 });
  await seedCompany({ name: "Corvid Security", stage: "term_sheet", stageDaysAgo: 5 });
  await seedCompany({ name: "Marlow Health", stage: "met", stageDaysAgo: 5, round: "seed" });
  await withDb((sql) => sql`update companies set raising_usd = 5000000 where user_id = ${E2E_USER} and name = 'Marlow Health'`);
});
test.afterAll(async () => {
  await removeOwn();
  if (parked.length) await withDb((sql) => sql`update people set archived_at = null where id in ${sql(parked)}`);
  await setRamp({ level: 1, showAll: true });
});

const EXAMPLES: { says: string; shows: (string | RegExp)[]; company: string; is: Record<string, unknown> }[] = [
  {
    says: "Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March",
    shows: ["New person: Jane Kim, CEO at Acme", "New company: Acme. Startup, Seed, fintech", "Paul Osei introduced you to Jane Kim", "Paul Osei sent you Acme", /Acme: .*Tracking, check back \w{3} Mar 1/],
    company: "Acme",
    is: { kind: "startup", round: "seed", sector: "fintech", deal_stage: "tracking" },
  },
  {
    says: "Call with Ravi Menon, founder of Tidewell, raising $3M seed. Send him the memo Friday",
    shows: ["New person: Ravi Menon, Founder at Tidewell", "New company: Tidewell. Startup, Seed, raising $3,000,000", /You promised: Send him the memo, due Fri/, "Tidewell: in your deal flow at Met"],
    company: "Tidewell",
    is: { kind: "startup", round: "seed", deal_stage: "met" },
  },
  { says: "Passed on Halcyon because the market is too small", shows: ["Halcyon: Passed, was Met. Reason: the market is too small"], company: "Halcyon", is: { deal_stage: "passed", pass_reason: "the market is too small" } },
  { says: "Moving Petrel Freight to diligence", shows: ["Petrel Freight: Diligence, was Met"], company: "Petrel Freight", is: { deal_stage: "diligence" } },
  { says: "Too early for Quillbase, check back in 3 months", shows: [/Quillbase: Tracking, was New, check back/], company: "Quillbase", is: { deal_stage: "tracking" } },
  { says: "We invested in Corvid Security", shows: ["Corvid Security: Invested, was Term sheet"], company: "Corvid Security", is: { deal_stage: "won", kind: "portfolio" } },
  { says: "Marlow Health is raising a $12M Series A", shows: ["Marlow Health: Series A (was Seed), raising $12,000,000 (was $5,000,000)"], company: "Marlow Health", is: { round: "series_a", deal_stage: "met" } },
  { says: "Lunch with Maya Lind from Benchmark", shows: ["New person: Maya Lind", "New company: Benchmark. Other", "Lunch with Maya Lind from Benchmark. Meeting, today"], company: "Benchmark", is: { kind: "other", deal_stage: null } },
];

for (const { says, shows, company: name, is } of EXAMPLES) {
  test(`SS-14 ${says}`, async ({ page }) => {
    const before = await everything();
    await say(page, says);
    for (const text of shows) await expect(lines(page).filter({ hasText: text }).first()).toBeVisible();
    await expect(box(page).getByText("Didn't read")).toHaveCount(0);
    expect(await scrollsSideways(page)).toBe(false);
    expect(await everything()).toEqual(before);

    await save(page).click();
    await expect(page.getByTestId("capture-saved")).toHaveText(/^Saved\. Undo$/);
    expect(await company(name)).toMatchObject(is);

    await page.getByTestId("capture-saved").getByRole("button", { name: "Undo" }).click();
    await expect(box(page).getByText("Undone.")).toBeVisible();
    expect(await everything()).toEqual(before);
  });
}

for (const says of ["Might pass on Halcyon", "Sequoia passed on Halcyon"]) {
  test(`SS-14 ${says}`, async ({ page }) => {
    await say(page, says);
    await expect(lines(page)).toContainText([`Didn't read: '${says}'`]);
    await expect(save(page)).toHaveCount(0);
  });
}

test("SS-2 asks which Priya, and Save waits for the answer", async ({ page }) => {
  await say(page, "Coffee with Priya today");
  await expect(save(page)).toBeDisabled();
  const which = box(page).getByRole("group", { name: "Which Priya?" });
  await expect(which.getByRole("radio", { checked: true })).toHaveCount(0);
  await which.getByRole("radio", { name: "Priya Nair" }).check();
  await save(page).click();
  await expect(page.getByTestId("capture-saved")).toBeVisible();
  const log = await withDb((sql) => sql`select p.full_name from interactions i join people p on p.id = i.person_id where p.user_id = ${E2E_USER} and p.full_name in ('Priya Shah', 'Priya Nair')`);
  expect(log.map((r) => r.full_name)).toEqual(["Priya Nair"]);
});

test("asks about a near match of a company, and reads again with the answer", async ({ page }) => {
  await say(page, "Passed on Quillbse");
  await expect(save(page)).toBeDisabled();
  await box(page).getByRole("radio", { name: "Quillbase", exact: true }).check();
  await expect(lines(page).filter({ hasText: "Quillbase: Passed, was New" })).toBeVisible();
  await expect(save(page)).toBeEnabled();
  await box(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("capture-preview")).toHaveCount(0);
});

test("SS-18 a deal that moved since the preview is left alone, and the owner is told", async ({ page }) => {
  await say(page, "Passed on Halcyon");
  await expect(save(page)).toBeEnabled();
  await withDb((sql) => sql`update companies set deal_stage = 'diligence' where user_id = ${E2E_USER} and name = 'Halcyon'`);
  await save(page).click();
  await expect(box(page).getByRole("alert")).toContainText("Nothing was saved. Halcyon is at Diligence now");
  expect(await company("Halcyon")).toMatchObject({ deal_stage: "diligence", pass_reason: null });
});

test("a person's page needs no name, and the timeline shows it", async ({ page }) => {
  await say(page, "Coffee yesterday, send them the memo by Friday", `/people/${dana}`);
  await expect(lines(page).first()).toContainText("Dana Ruiz: Coffee. Meeting");
  await save(page).click();
  await expect(page.getByTestId("timeline-item").filter({ hasText: "Send them the memo" })).toBeVisible();
  await page.getByTestId("capture-saved").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("timeline-item")).toHaveCount(0);
});

test("a question is answered, and an unreadable line says so", async ({ page }) => {
  await say(page, "what do I know about Dana?");
  await expect(page.getByTestId("capture-answer")).toContainText("Dana Ruiz");
  await expect(save(page)).toHaveCount(0);
  await say(page, "hmm");
  await expect(box(page)).toContainText("I couldn't read that. Try: Lunch with Maya today");
});

test("SS-13 level 1 gains one field and no other control", async ({ page }) => {
  await setRamp({ level: 1, showAll: false });
  await page.goto("/");
  await expect(box(page).getByRole("textbox")).toHaveCount(1);
  await expect(box(page).getByRole("button")).toHaveCount(0);
  await expect(box(page).getByText("Try: “Coffee with Priya yesterday”")).toBeVisible();
  await expect(box(page).getByRole("combobox")).toHaveCount(0);
  await say(page, "Passed on Petrel Freight");
  await expect(box(page).getByRole("combobox")).toHaveCount(0);
  await expect(save(page)).toBeEnabled();
});
