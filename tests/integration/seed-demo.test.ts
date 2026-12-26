import { execFileSync } from "node:child_process";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, people, userSettings } from "@/db/schema";
import { DEAL_STAGES } from "@/domain/enums";
import { companyAsks, portfolioBoard } from "@/server/queries/asks";
import { listPeople } from "@/server/queries/people";
import { nextStepsFor } from "@/server/queries/next-steps";
import { ownerFeatures } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * The demo book (spec 0007 section 5, review finding 20): the script itself is
 * run, against the test database, as an owner of its own.
 */

const OWNER = "seed-demo-user";
const DAY_MS = 86_400_000;

/** Run scripts/seed-demo.ts as `npm run seed:demo -- <args>` does, and return what it printed. */
function seed(...args: string[]): string {
  const root = process.cwd();
  return execFileSync(path.join(root, "node_modules/.bin/tsx"), ["scripts/seed-demo.ts", ...args], {
    cwd: root,
    env: { ...process.env, DEV_USER_ID: OWNER },
    encoding: "utf8",
  });
}

const ownedPeople = () => getDb().select().from(people).where(eq(people.userId, OWNER));
const ownedCompanies = () => getDb().select().from(companies).where(eq(companies.userId, OWNER));
const level = async () => (await getDb().select().from(userSettings).where(eq(userSettings.userId, OWNER)))[0]?.level;

beforeAll(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

describe("the demo book", () => {
  it("has a deal at every stage; the lost one has a founder, a reason, and someone other than Paul or Leo to tell", async () => {
    expect(seed("--level", "6")).toContain(`for ${OWNER}, at level 6.`);
    expect(await level()).toBe(6);

    const all = await ownedCompanies();
    const everyone = await ownedPeople();
    const staged = new Set(all.map((c) => c.dealStage));
    expect(DEAL_STAGES.filter((s) => !staged.has(s))).toEqual([]);

    const lost = all.filter((c) => c.dealStage === "lost");
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ kind: "startup", passReason: "They took a term sheet elsewhere" });
    const daysSince = (Date.now() - lost[0].dealStageSince!.getTime()) / DAY_MS;
    expect(daysSince).toBeGreaterThan(10.5);
    expect(daysSince).toBeLessThan(13.5);
    expect(everyone.filter((p) => p.companyId === lost[0].id && p.roles.includes("founder"))).toHaveLength(1);

    const source = everyone.find((p) => p.id === lost[0].sourcePersonId);
    expect(source).toBeDefined();
    expect(["Paul Reyes", "Leo Park"]).not.toContain(source!.fullName);
    // So the step that closes the loop on a lost deal is one the demo shows: it leads for whoever sent it.
    const now = new Date();
    const steps = await nextStepsFor((await listPeople({}, now)).filter((p) => p.id === source!.id), await ownerFeatures(OWNER), now);
    expect(steps.get(source!.id)?.[0]).toMatchObject({ kind: "source_loop", companyId: lost[0].id, company: lost[0].name });
  });

  it("shows the portfolio at work: asks open, someone to ask, someone to find, and help already given", async () => {
    const board = await portfolioBoard();
    expect(board.companies.map((c) => [c.name, c.asks.map((a) => a.title)])).toEqual([
      ["Larkspur Labs", ["Two design partners running AI in production"]],
      ["Okapi Systems", ["VP Sales", "A lead for the Series A"]],
    ]);
    expect(board.help.current.intros + board.help.previous.intros).toBeGreaterThan(0);
    const okapi = board.companies[1];
    const { open } = await companyAsks(okapi.id);
    // The round has nobody yet, and the investors in the book are who might help.
    expect(open[1].helpers.map((h) => h.name)).toEqual(expect.arrayContaining(["Leo Park", "Ingrid Solberg"]));
    const now = new Date();
    const steps = await nextStepsFor(await listPeople({}, now), await ownerFeatures(OWNER), now);
    const titles = [...steps.values()].flat().map((s) => s.title);
    expect(titles).toContain("Ask Dana if they're open to meeting Okapi Systems");
    // Noor has a reminder a few days out, so nothing is asked of that company yet; the Series A is.
    expect(titles).toContain("Find someone for Okapi Systems: A lead for the Series A");
  });

  it("is left alone without --reset, and with it is replaced, not added to, at level 1 when none is given", async () => {
    const before = { people: (await ownedPeople()).length, companies: (await ownedCompanies()).length };
    expect(before.people).toBeGreaterThan(20);

    expect(seed()).toContain(`${OWNER} already has ${before.people} people and ${before.companies} companies. Use --reset to replace them.`);
    expect(await level()).toBe(6);

    expect(seed("--reset")).toContain(`Seeded ${before.people} people and ${before.companies} companies for ${OWNER}, at level 1.`);
    expect({ people: (await ownedPeople()).length, companies: (await ownedCompanies()).length }).toEqual(before);
    expect(await level()).toBe(1);
  });
});
