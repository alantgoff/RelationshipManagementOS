import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { undoLastTurn } from "@/agent/undo";
import { getDb } from "@/db/client";
import { agentTurns, companies, people } from "@/db/schema";
import type { ImportedPerson } from "@/domain/csv";
import { createCompany, setDealSource, updateCompany } from "@/server/actions/companies";
import { importPeople } from "@/server/actions/import";
import { logInteraction } from "@/server/actions/interactions";
import { createPerson, mergePeople, updatePerson } from "@/server/actions/people";
import { runAsOwner } from "@/server/auth";
import { linkCompany } from "@/server/company-helpers";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0007 section 1: a company name written anywhere on a person links a
 * company record, and `people.company` always equals that company's name.
 */

const OWNER = "test-user";
const OTHER = "other-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const personRow = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];
const companyRow = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const companiesOf = (userId = OWNER) => getDb().select().from(companies).where(eq(companies.userId, userId)).orderBy(companies.name);

/** Every person's name for their company must be the linked company's own, or both must be empty. */
async function expectNamesAndLinksAgree() {
  const names = new Map((await getDb().select().from(companies)).map((c) => [c.id, c]));
  for (const p of await getDb().select().from(people)) {
    if (p.companyId === null) expect(p.company, p.fullName).toBeNull();
    else {
      expect(p.company, p.fullName).toBe(names.get(p.companyId)?.name);
      expect(names.get(p.companyId)?.userId, p.fullName).toBe(p.userId);
    }
  }
}

describe("VC-1: a company written on a person is created once and linked", () => {
  it("creates the company with the first person and joins the second to it, whatever the case", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "  Halcyon ", roles: ["founder"] });
    const marc = await createPerson({ fullName: "Marc Olsen", company: "HALCYON" });

    const [halcyon, ...rest] = await companiesOf();
    expect(rest).toEqual([]);
    expect(halcyon.name).toBe("Halcyon");
    expect(await personRow(priya.id)).toMatchObject({ company: "Halcyon", companyId: halcyon.id });
    // The second person takes the company's own spelling, not the one typed.
    expect(await personRow(marc.id)).toMatchObject({ company: "Halcyon", companyId: halcyon.id });
  });

  it("renaming the company renames it on everyone there, and leaves their own records unedited", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const marc = await createPerson({ fullName: "Marc Olsen", company: "halcyon" });
    const elsewhere = await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    const edited = daysAgo(30);
    await getDb().update(people).set({ updatedAt: edited });
    const { companyId } = await personRow(priya.id);

    await updateCompany(companyId!, { name: "Halcyon Labs", kind: "startup" });

    expect(await personRow(priya.id)).toMatchObject({ company: "Halcyon Labs", companyId, updatedAt: edited });
    expect(await personRow(marc.id)).toMatchObject({ company: "Halcyon Labs", companyId, updatedAt: edited });
    expect((await personRow(elsewhere.id)).company).toBe("Northwind");
    // The old name is free again, and the new one is found in any case.
    const joiner = await createPerson({ fullName: "Kofi Mensah", company: "halcyon labs" });
    expect(await personRow(joiner.id)).toMatchObject({ company: "Halcyon Labs", companyId });
    await expectNamesAndLinksAgree();
  });

  it("refuses to rename a company onto another company's name, in any case, and changes nothing", async () => {
    const a = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    const { companyId } = await personRow(a.id);

    await expect(updateCompany(companyId!, { name: "NORTHWIND", kind: "other" })).rejects.toThrow("You already have a company called Northwind.");
    expect((await companiesOf()).map((c) => c.name)).toEqual(["Halcyon", "Northwind"]);
    expect((await personRow(a.id)).company).toBe("Halcyon");

    // Fixing only the case of its own name is not a clash.
    await updateCompany(companyId!, { name: "HALCYON", kind: "other" });
    expect(await personRow(a.id)).toMatchObject({ company: "HALCYON", companyId });
  });

  it("clearing the name unlinks the person and keeps the company", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    await updatePerson(id, { fullName: "Priya Shah", company: "" });
    expect(await personRow(id)).toMatchObject({ company: null, companyId: null });
    expect((await companiesOf()).map((c) => c.name)).toEqual(["Halcyon"]);

    await updatePerson(id, { fullName: "Priya Shah", company: "Halcyon" });
    await updatePerson(id, { fullName: "Priya Shah", company: null });
    expect(await personRow(id)).toMatchObject({ company: null, companyId: null });
  });

  it("writing a different name moves the person to that company", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    await updatePerson(id, { fullName: "Priya Shah", company: "Northwind" });
    const [halcyon, northwind] = await companiesOf();
    expect([halcyon.name, northwind.name]).toEqual(["Halcyon", "Northwind"]);
    expect(await personRow(id)).toMatchObject({ company: "Northwind", companyId: northwind.id });
  });

  it("a save without a company field leaves the name and the link alone", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    const before = await personRow(id);
    await updatePerson(id, { fullName: "Priya S. Shah", roles: ["founder"] });
    expect(await personRow(id)).toMatchObject({ fullName: "Priya S. Shah", company: "Halcyon", companyId: before.companyId });
  });

  it("a person with no company, or only spaces for one, has neither a name nor a link", async () => {
    const none = await createPerson({ fullName: "Priya Shah" });
    const blank = await createPerson({ fullName: "Marc Olsen", company: "   " });
    expect(await personRow(none.id)).toMatchObject({ company: null, companyId: null });
    expect(await personRow(blank.id)).toMatchObject({ company: null, companyId: null });
    expect(await companiesOf()).toEqual([]);
  });

  it("a person who fails to save leaves no company behind", async () => {
    // Postgres refuses a NUL in text, so the person's insert fails after the company was linked.
    await expect(createPerson({ fullName: "Priya\u0000Shah", company: "Halcyon" })).rejects.toThrow();
    expect(await companiesOf()).toEqual([]);
  });

  it("linkCompany returns nothing for an empty name and the company's own spelling otherwise", async () => {
    const db = getDb();
    expect(await linkCompany(db, OWNER, null)).toBeNull();
    expect(await linkCompany(db, OWNER, undefined)).toBeNull();
    expect(await linkCompany(db, OWNER, " \t ")).toBeNull();
    const first = await linkCompany(db, OWNER, " Halcyon ", "startup");
    expect(first?.name).toBe("Halcyon");
    expect(await linkCompany(db, OWNER, "hALCYON", "investor")).toEqual(first);
    expect((await companiesOf()).map((c) => [c.name, c.kind])).toEqual([["Halcyon", "startup"]]);
  });

  it("two people added at once at the same new company make one company", async () => {
    const spellings = ["Novel Labs", "novel labs", "NOVEL LABS", "Novel labs", "novel Labs", "Novel Labs"];
    const created = await Promise.all(spellings.map((company, i) => createPerson({ fullName: `Person ${i}`, company, roles: ["founder"] })));

    const [novel, ...rest] = await companiesOf();
    expect(rest).toEqual([]);
    expect(novel.kind).toBe("startup");
    for (const { id } of created) expect(await personRow(id)).toMatchObject({ company: novel.name, companyId: novel.id });
  });
});

describe("VC-2: a company's kind comes from the people written on it, until it has one", () => {
  const kindOf = async (personId: string) => (await companyRow((await personRow(personId)).companyId!)).kind;

  it("a founder's is a startup, an LP's an LP, an investor's an investor, anyone else's other", async () => {
    const founder = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const prospect = await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["prospective_lp"] });
    const lp = await createPerson({ fullName: "Hiro Tanaka", company: "Tanaka Endowment", roles: ["committed_lp"] });
    const investor = await createPerson({ fullName: "Leo Park", company: "Northstar Ventures", roles: ["co_investor"] });
    const operator = await createPerson({ fullName: "Ines Duarte", company: "Northwind", roles: ["operator"] });
    const founderFirst = await createPerson({ fullName: "Omar Haddad", company: "Haddad Studio", roles: ["co_investor", "prospective_lp", "founder"] });
    const lpBeforeInvestor = await createPerson({ fullName: "Ana Lima", company: "Seedwell", roles: ["co_investor", "prospective_lp"] });

    expect(await kindOf(founder.id)).toBe("startup");
    expect(await kindOf(prospect.id)).toBe("lp");
    expect(await kindOf(lp.id)).toBe("lp");
    expect(await kindOf(investor.id)).toBe("investor");
    expect(await kindOf(operator.id)).toBe("other");
    expect(await kindOf(founderFirst.id)).toBe("startup");
    expect(await kindOf(lpBeforeInvestor.id)).toBe("lp");
  });

  it("an edit that writes a new company name takes the kind from the roles being saved", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah" });
    await updatePerson(id, { fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    expect(await kindOf(id)).toBe("startup");
  });

  // Review findings 10, 22 and 35: the ramp asks for a company at level 1 and offers roles at level 3,
  // so a company typed in the first days was "other" for good and the startup rules never reached it.
  it("ticking Founder later on someone whose company is still Other makes it a startup", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    expect(await kindOf(id)).toBe("other");
    await updatePerson(id, { fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    expect(await kindOf(id)).toBe("startup");
  });

  it("an LP's company at Other becomes an LP, an investor's an investor, and a role that says nothing leaves it Other", async () => {
    const lp = await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office" });
    const investor = await createPerson({ fullName: "Leo Park", company: "Northstar Ventures" });
    const operator = await createPerson({ fullName: "Ines Duarte", company: "Northwind" });

    await updatePerson(lp.id, { fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["prospective_lp"] });
    await updatePerson(investor.id, { fullName: "Leo Park", company: "Northstar Ventures", roles: ["co_investor"] });
    await updatePerson(operator.id, { fullName: "Ines Duarte", company: "Northwind", roles: ["operator", "deal_source"] });

    expect(await kindOf(lp.id)).toBe("lp");
    expect(await kindOf(investor.id)).toBe("investor");
    expect(await kindOf(operator.id)).toBe("other");
  });

  it("someone with a role who joins a company still at Other gives it its kind", async () => {
    const operator = await createPerson({ fullName: "Ines Duarte", company: "Northwind", roles: ["operator"] });
    const founder = await createPerson({ fullName: "Priya Shah", company: "northwind", roles: ["founder"] });
    expect((await personRow(founder.id)).companyId).toBe((await personRow(operator.id)).companyId);
    expect(await kindOf(operator.id)).toBe("startup");
  });

  it("a company that is already a startup, an investor, an LP or in the portfolio is never changed by a role", async () => {
    const startup = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const investor = await createPerson({ fullName: "Leo Park", company: "Northstar Ventures", roles: ["co_investor"] });
    const lp = await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["prospective_lp"] });
    const portfolio = await createCompany({ name: "Okapi Systems", kind: "portfolio" });

    // Created at each company, with roles that would say something else.
    await createPerson({ fullName: "Hiro Tanaka", company: "halcyon", roles: ["committed_lp"] });
    await createPerson({ fullName: "Ana Lima", company: "northstar ventures", roles: ["founder"] });
    await createPerson({ fullName: "Nils Lindqvist", company: "lindqvist family office", roles: ["founder"] });
    const cfo = await createPerson({ fullName: "Kofi Mensah", company: "okapi systems", roles: ["founder", "co_investor"] });
    // And edited there.
    await updatePerson(startup.id, { fullName: "Priya Shah", company: "Halcyon", roles: ["co_investor", "prospective_lp"] });
    await updatePerson(investor.id, { fullName: "Leo Park", company: "Northstar Ventures", roles: ["founder"] });
    await updatePerson(lp.id, { fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["founder"] });

    expect(await kindOf(startup.id)).toBe("startup");
    expect(await kindOf(investor.id)).toBe("investor");
    expect(await kindOf(lp.id)).toBe("lp");
    expect((await personRow(cfo.id)).companyId).toBe(portfolio.id);
    expect((await companyRow(portfolio.id)).kind).toBe("portfolio");
  });

  it("a merge that brings a role to a company still at Other gives it its kind", async () => {
    const target = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    const duplicate = await createPerson({ fullName: "Priya S.", roles: ["founder"] });
    expect(await kindOf(target.id)).toBe("other");
    await mergePeople(target.id, duplicate.id);
    expect(await kindOf(target.id)).toBe("startup");
  });

  it("the assistant marking someone a founder does the same", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER, steps: 1 }).returning({ id: agentTurns.id });
    const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: new Date(), tz: "UTC" };
    const call = { id: "kind_1", type: "function" as const, function: { name: "update_person", arguments: JSON.stringify({ person_id: shortId(id), roles: ["founder"] }) } };
    expect((await runAsOwner(OWNER, "eval", () => executeToolCall(call, ctx))).ok).toBe(true);
    expect(await kindOf(id)).toBe("startup");
  });

  it("the kind can be changed on the company, and later links keep the change", async () => {
    const { id } = await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["prospective_lp"] });
    const { companyId } = await personRow(id);
    await updateCompany(companyId!, { name: "Lindqvist Family Office", kind: "investor" });
    expect(await kindOf(id)).toBe("investor");

    await createPerson({ fullName: "Nils Lindqvist", company: "Lindqvist Family Office", roles: ["founder"] });
    expect(await kindOf(id)).toBe("investor");
  });
});

describe("VC-8: one owner's company names never reach another owner's companies", () => {
  it("the same name under two owners is two companies, and each owner's people link to their own", async () => {
    const mine = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    actAs(OTHER);
    const theirs = await createPerson({ fullName: "Marc Olsen", company: "halcyon", roles: ["co_investor"] });
    actAs(OWNER);

    const [[myCompany], [theirCompany]] = await Promise.all([companiesOf(OWNER), companiesOf(OTHER)]);
    expect(myCompany.id).not.toBe(theirCompany.id);
    expect(myCompany).toMatchObject({ name: "Halcyon", kind: "startup" });
    // Their spelling and kind are their own: nothing was read from the first owner's company.
    expect(theirCompany).toMatchObject({ name: "halcyon", kind: "investor" });
    expect((await personRow(mine.id)).companyId).toBe(myCompany.id);
    expect((await personRow(theirs.id)).companyId).toBe(theirCompany.id);

    const db = getDb();
    expect((await linkCompany(db, OTHER, "HALCYON"))?.id).toBe(theirCompany.id);
    expect((await linkCompany(db, OWNER, "HALCYON"))?.id).toBe(myCompany.id);
  });

  it("renaming one owner's company leaves the other owner's company and people untouched", async () => {
    const mine = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    actAs(OTHER);
    const theirs = await createPerson({ fullName: "Marc Olsen", company: "Halcyon" });
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    actAs(OWNER);

    // "Northwind" is taken only in the other owner's book, so it is free here.
    await updateCompany((await personRow(mine.id)).companyId!, { name: "Northwind", kind: "other" });
    expect((await personRow(mine.id)).company).toBe("Northwind");
    expect((await personRow(theirs.id)).company).toBe("Halcyon");
    expect((await companiesOf(OTHER)).map((c) => c.name)).toEqual(["Halcyon", "Northwind"]);
    await expectNamesAndLinksAgree();
  });

  it("an edit of someone else's person is refused and leaves no company behind", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    actAs(OTHER);
    await expect(updatePerson(id, { fullName: "Hijack", company: "Shell Co" })).rejects.toThrow("Person not found");
    actAs(OWNER);

    expect(await personRow(id)).toMatchObject({ fullName: "Priya Shah", company: "Halcyon" });
    expect(await companiesOf(OTHER)).toEqual([]);
    expect((await companiesOf(OWNER)).map((c) => c.name)).toEqual(["Halcyon"]);
  });
});

describe("CSV import links companies", () => {
  const row = (fullName: string, extra: Partial<ImportedPerson> = {}): ImportedPerson => ({ fullName, roles: [], tags: [], ...extra });

  it("new rows join or create their companies; a blank company links nothing", async () => {
    const existing = await createPerson({ fullName: "Leo Park", company: "Northstar Ventures", roles: ["co_investor"] });
    const result = await importPeople({
      people: [
        row("Priya Shah", { company: "Halcyon", roles: ["founder"] }),
        row("Marc Olsen", { company: "HALCYON" }),
        row("Ana Lima", { company: "northstar ventures", roles: ["founder"] }),
        row("Ines Duarte", { company: "" }),
        row("Kofi Mensah"),
      ],
      decisions: {},
    });
    expect(result).toEqual({ created: 5, merged: 0, skipped: 0 });

    const byName = new Map((await getDb().select().from(people)).map((p) => [p.fullName, p]));
    const all = await companiesOf();
    expect(all.map((c) => [c.name, c.kind])).toEqual([
      ["Halcyon", "startup"],
      ["Northstar Ventures", "investor"],
    ]);
    const [halcyon, northstar] = all;
    expect(byName.get("Priya Shah")).toMatchObject({ company: "Halcyon", companyId: halcyon.id });
    expect(byName.get("Marc Olsen")).toMatchObject({ company: "Halcyon", companyId: halcyon.id });
    // Joins the company that was already there, with its spelling and its kind.
    expect(byName.get("Ana Lima")).toMatchObject({ company: "Northstar Ventures", companyId: northstar.id });
    expect(northstar.id).toBe((await personRow(existing.id)).companyId);
    expect(byName.get("Ines Duarte")).toMatchObject({ company: null, companyId: null });
    expect(byName.get("Kofi Mensah")).toMatchObject({ company: null, companyId: null });
  });

  it("a new company's kind comes from every row there, a founder first, whatever the order of the rows", async () => {
    const result = await importPeople({
      people: [
        row("Cy Finance", { company: "Cobalt", title: "CFO" }),
        row("Di Founder", { company: "cobalt", roles: ["founder"] }),
        row("Greta Lindqvist", { company: "Seedwell", roles: ["prospective_lp"] }),
        row("Omar Haddad", { company: "Seedwell", roles: ["founder"] }),
        row("Leo Park", { company: "Northstar Ventures", roles: ["co_investor"] }),
        row("Hiro Tanaka", { company: "Northstar Ventures", roles: ["committed_lp"] }),
        row("Ines Duarte", { company: "Northwind", roles: ["operator"] }),
        // A skipped row says nothing about its company.
        row("Skipped Founder", { company: "Northwind", roles: ["founder"] }),
      ],
      decisions: { 7: { action: "skip" } },
    });
    expect(result).toEqual({ created: 7, merged: 0, skipped: 1 });
    expect((await companiesOf()).map((c) => [c.name, c.kind])).toEqual([
      ["Cobalt", "startup"],
      ["Northstar Ventures", "lp"],
      ["Northwind", "other"],
      ["Seedwell", "startup"],
    ]);
  });

  it("a merged row that brings a role gives a company still at Other its kind, and leaves any other kind alone", async () => {
    const early = await createPerson({ fullName: "Priya Shah", email: "priya@halcyon.example", company: "Halcyon" });
    const partner = await createPerson({ fullName: "Leo Park", email: "leo@northstar.example", company: "Northstar Ventures", roles: ["co_investor"] });
    await importPeople({
      people: [
        row("Priya Shah", { email: "priya@halcyon.example", roles: ["founder"] }),
        row("Leo Park", { email: "leo@northstar.example", roles: ["founder"] }),
      ],
      decisions: { 0: { action: "merge", existingId: early.id }, 1: { action: "merge", existingId: partner.id } },
    });
    expect((await companiesOf()).map((c) => [c.name, c.kind])).toEqual([
      ["Halcyon", "startup"],
      ["Northstar Ventures", "investor"],
    ]);
  });

  it("a merged row fills an empty company from the file and keeps one that is already set", async () => {
    const empty = await createPerson({ fullName: "Priya Shah", email: "priya@halcyon.example" });
    const settled = await createPerson({ fullName: "Leo Park", email: "leo@northstar.example", company: "Northstar Ventures" });
    const result = await importPeople({
      people: [
        row("Priya Shah", { email: "priya@halcyon.example", company: "Halcyon", roles: ["founder"] }),
        row("Leo Park", { email: "leo@northstar.example", company: "Somewhere Else" }),
      ],
      decisions: { 0: { action: "merge", existingId: empty.id }, 1: { action: "merge", existingId: settled.id } },
    });
    expect(result).toEqual({ created: 0, merged: 2, skipped: 0 });

    const all = await companiesOf();
    expect(all.map((c) => [c.name, c.kind])).toEqual([
      ["Halcyon", "startup"],
      ["Northstar Ventures", "other"],
    ]);
    expect(await personRow(empty.id)).toMatchObject({ company: "Halcyon", companyId: all[0].id });
    expect(await personRow(settled.id)).toMatchObject({ company: "Northstar Ventures", companyId: all[1].id });
  });

  it("an import that fails part way keeps none of the companies it linked", async () => {
    // Postgres refuses a NUL in text, so the second row fails after the first has linked its company.
    const unsavable = row("Marc\u0000Olsen", { company: "Northwind" });
    await expect(importPeople({ people: [row("Priya Shah", { company: "Halcyon" }), unsavable], decisions: {} })).rejects.toThrow();
    expect(await getDb().select().from(people)).toEqual([]);
    expect(await companiesOf()).toEqual([]);
  });
});

describe("merging two people keeps name and link together", () => {
  it("a target with no company takes the other record's company and its link", async () => {
    const target = await createPerson({ fullName: "Priya Shah" });
    const duplicate = await createPerson({ fullName: "Priya S.", company: "Halcyon", roles: ["founder"] });
    const { companyId } = await personRow(duplicate.id);
    await mergePeople(target.id, duplicate.id);
    expect(await personRow(target.id)).toMatchObject({ company: "Halcyon", companyId });
  });

  it("a target with a company keeps its own", async () => {
    const target = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    const duplicate = await createPerson({ fullName: "Priya S.", company: "Northwind" });
    const { companyId } = await personRow(target.id);
    await mergePeople(target.id, duplicate.id);
    expect(await personRow(target.id)).toMatchObject({ company: "Halcyon", companyId });
    expect((await companiesOf()).map((c) => c.name)).toEqual(["Halcyon", "Northwind"]);
  });

  it("deals the merged-away person sent are credited to the one who stays", async () => {
    const target = await createPerson({ fullName: "Paul Reyes", roles: ["deal_source"] });
    const duplicate = await createPerson({ fullName: "Paul R.", roles: ["deal_source"] });
    const { id } = await createCompany({ name: "Halcyon", kind: "startup" });
    await setDealSource(id, duplicate.id);
    await mergePeople(target.id, duplicate.id);
    expect((await companyRow(id)).sourcePersonId).toBe(target.id);
  });
});

describe("undoing the assistant's change to a person keeps name and link together", () => {
  let n = 0;
  /** Run one tool call as the assistant, in a turn of its own. */
  async function tool(name: string, args: Record<string, unknown>) {
    const [turn] = await getDb().insert(agentTurns).values({ userId: OWNER, steps: 1 }).returning({ id: agentTurns.id });
    const ctx: ToolContext = { userId: OWNER, turnId: turn.id, sourceMessageId: "00000000-0000-0000-0000-000000000000", now: new Date(), tz: "UTC" };
    const out = await runAsOwner(OWNER, "eval", () =>
      executeToolCall({ id: `company_${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx),
    );
    expect(out.ok, out.text).toBe(true);
    return out;
  }
  const undo = () => runAsOwner(OWNER, "eval", () => undoLastTurn(OWNER));

  it("an undone company edit restores the old name and the old link", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const before = await personRow(id);
    await tool("update_person", { person_id: shortId(id), company: "Northwind", company_change: "move" });
    const moved = await personRow(id);
    expect(moved.company).toBe("Northwind");
    expect(moved.companyId).not.toBe(before.companyId);

    expect(await undo()).toBe("Undid: Updated Priya Shah (company).");
    expect(await personRow(id)).toMatchObject({ company: "Halcyon", companyId: before.companyId });
    await expectNamesAndLinksAgree();
  });

  it("an undone edit that first gave someone a company leaves them with neither name nor link", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah" });
    await tool("update_person", { person_id: shortId(id), company: "Halcyon" });
    expect((await personRow(id)).companyId).not.toBeNull();

    await undo();
    expect(await personRow(id)).toMatchObject({ company: null, companyId: null });
  });

  it("an edit that joined a company in another spelling is undone all the same", async () => {
    const colleague = await createPerson({ fullName: "Marc Olsen", company: "Halcyon" });
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Northwind" });
    const before = await personRow(id);
    await tool("update_person", { person_id: shortId(id), company: "halcyon" });
    expect(await personRow(id)).toMatchObject({ company: "Halcyon", companyId: (await personRow(colleague.id)).companyId });

    await undo();
    expect(await personRow(id)).toMatchObject({ company: "Northwind", companyId: before.companyId });
  });

  it("a company the owner renamed since is left alone, still matching its link", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah", company: "Halcyon" });
    await tool("update_person", { person_id: shortId(id), company: "Northwind", company_change: "move" });
    const { companyId } = await personRow(id);
    await updateCompany(companyId!, { name: "Northwind Systems", kind: "other" });

    expect(await undo()).toContain("left company alone because it changed since");
    expect(await personRow(id)).toMatchObject({ company: "Northwind Systems", companyId });
  });

  it("an undone create removes the person; the company it made stays, linked to nobody", async () => {
    await tool("create_person", { full_name: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    expect(await undo()).toBe("Undid: Added Priya Shah.");
    expect(await getDb().select().from(people)).toEqual([]);
    expect((await companiesOf()).map((c) => c.name)).toEqual(["Halcyon"]);
  });

  it("a created person who has history by then is archived with their company still linked", async () => {
    await tool("create_person", { full_name: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    const [priya] = await getDb().select().from(people);
    await logInteraction({ personId: priya.id, type: "call", summary: "First call" });

    await undo();
    const [halcyon] = await companiesOf();
    const after = await personRow(priya.id);
    expect(after.archivedAt).not.toBeNull();
    expect(after).toMatchObject({ company: "Halcyon", companyId: halcyon.id });
  });
});
