import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { executeToolCall, shortId, type ToolContext } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentTurns, companies, people } from "@/db/schema";
import type { ImportedPerson } from "@/domain/csv";
import { createCompany, updateCompany } from "@/server/actions/companies";
import { importPeople } from "@/server/actions/import";
import { advanceLpStage, createPerson, mergePeople, setLpStage, updatePerson } from "@/server/actions/people";
import { runAsOwner } from "@/server/auth";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0007 section 1: a company's kind comes from the roles of the people
 * written on it, and linking a person never changes a kind except from Other
 * (review findings 10, 22 and 35).
 */

const OWNER = "test-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const personRow = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];
const companyRow = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const companiesOf = (userId = OWNER) => getDb().select().from(companies).where(eq(companies.userId, userId)).orderBy(companies.name);

describe("VC-2: a company's kind comes from the people written on it, until it has one", () => {
  const kindOf = async (personId: string) => (await companyRow((await personRow(personId)).companyId!)).kind;

  it("an LP stage set from someone's page gives them an LP role, and their company still at Other becomes an LP", async () => {
    const greta = await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: [] });
    expect(await kindOf(greta.id)).toBe("other");
    await setLpStage(greta.id, "identified");
    expect(await kindOf(greta.id)).toBe("lp");

    // The one-tap move does the same for someone whose stage was set before their company was typed.
    const hiro = await createPerson({ fullName: "Hiro Tanaka", roles: [], lpStage: "identified" });
    await updatePerson(hiro.id, { fullName: "Hiro Tanaka", company: "Tanaka Endowment", roles: [] });
    await getDb().update(companies).set({ kind: "other" }).where(eq(companies.id, (await personRow(hiro.id)).companyId!));
    expect(await advanceLpStage(hiro.id, "identified", "intro_made")).toEqual({ moved: true, stage: "intro_made" });
    expect(await kindOf(hiro.id)).toBe("lp");

    // A kind the company already has is never changed by an LP stage: a founder who also invests in the fund.
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"] });
    await setLpStage(priya.id, "first_meeting");
    expect(await kindOf(priya.id)).toBe("startup");
  });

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

describe("CSV import gives a company its kind", () => {
  const row = (fullName: string, extra: Partial<ImportedPerson> = {}): ImportedPerson => ({ fullName, roles: [], tags: [], ...extra });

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
});
