import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createBindingCode } from "@/agent/store";
import { shortId } from "@/agent/tools";
import { getDb } from "@/db/client";
import { agentActions, companies, people, userSettings } from "@/db/schema";
import { archiveCompany, setDealSource, setDealStage, updateCompany } from "@/server/actions/companies";
import { archivePerson, createPerson, updatePerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { dealLeftBehind, listCompanyNames } from "@/server/company-helpers";
import { dealsBoard } from "@/server/queries/companies";
import { ownerFeatures } from "@/server/queries/progress";
import type { PersonInput } from "@/server/validation";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";
import { FakeLine, makeDeps, say, scriptedModel, text, toolCall, toolResults } from "./agent-harness";

/**
 * Correcting a company's name on a person (review findings 11, 21 and 36). A
 * changed name used to be a move, always: the misspelt company kept the deal
 * with nobody attached and a second company took the founder. Now the owner
 * says which was meant. "rename" renames the company itself, for everyone
 * there; "move" (or nothing) links the person to the company of the new name.
 */

const OWNER = "rename-user";
const OTHER = "rename-other";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: "UTC", defaultCadences: {} });
});
afterAll(teardownDb);

const personRow = async (id: string) => (await getDb().select().from(people).where(eq(people.id, id)))[0];
const companyRow = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const companiesOf = (userId = OWNER) => getDb().select().from(companies).where(eq(companies.userId, userId)).orderBy(companies.name);
const namesOf = async (userId = OWNER) => (await companiesOf(userId)).map((c) => c.name);

/**
 * Halcyon, misspelt, at Term sheet for four days: Priya founded it, Marc works
 * there, Paul sent it, and the owner has written what it is raising and a note.
 */
async function halcyn() {
  const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyn", roles: ["founder"], title: "CEO" });
  const marc = await createPerson({ fullName: "Marc Olsen", company: "Halcyn", roles: ["operator"] });
  const paul = await createPerson({ fullName: "Paul Reyes", roles: ["deal_source"] });
  const companyId = (await personRow(priya.id)).companyId!;
  await updateCompany(companyId, { name: "Halcyn", kind: "startup", round: "seed", sector: "AI", raisingUsd: 8_000_000, notes: "Strong pull from design partners" });
  await setDealSource(companyId, paul.id);
  await setDealStage(companyId, "term_sheet");
  await getDb().update(companies).set({ dealStageSince: daysAgo(4) }).where(eq(companies.id, companyId));
  return { priya: priya.id, marc: marc.id, paul: paul.id, companyId, before: await companyRow(companyId) };
}

/** The Deals board as the owner sees it with everything unlocked. */
async function board() {
  await getDb().update(userSettings).set({ showAllFeatures: true }).where(eq(userSettings.userId, OWNER));
  return dealsBoard(await ownerFeatures(OWNER));
}

/** Save Priya's form with some of it changed. */
const edit = (id: string, fields: Partial<PersonInput>) => updatePerson(id, { fullName: "Priya Shah", roles: ["founder"], title: "CEO", ...fields });

describe("the person form says whether the company was renamed or the person moved", () => {
  it("rename: the company takes the new name for everyone there and keeps its deal, its source, its notes and its lead", async () => {
    const { priya, marc, paul, companyId, before } = await halcyn();

    await edit(priya, { company: "Halcyon", companyChange: "rename" });

    expect(await namesOf()).toEqual(["Halcyon"]);
    const after = await companyRow(companyId);
    expect(after).toMatchObject({
      name: "Halcyon",
      kind: "startup",
      dealStage: "term_sheet",
      dealStageSince: before.dealStageSince,
      sourcePersonId: paul,
      round: "seed",
      sector: "AI",
      raisingUsd: 8_000_000,
      notes: "Strong pull from design partners",
    });
    expect(await personRow(priya)).toMatchObject({ company: "Halcyon", companyId });
    expect(await personRow(marc)).toMatchObject({ company: "Halcyon", companyId });

    // The deal still has its founder, so it still has a step to ask about.
    const [deal, ...rest] = await board();
    expect(rest).toEqual([]);
    expect(deal).toMatchObject({ company: "Halcyon", stage: "term_sheet", lead: { id: priya, name: "Priya Shah" } });
    expect(deal.step).not.toBeNull();
  });

  it("move: the old company stays as it was, with its deal and its other people, and the person joins a new one", async () => {
    const { priya, marc, paul, companyId, before } = await halcyn();

    await edit(priya, { company: "Northwind", companyChange: "move" });

    expect(await namesOf()).toEqual(["Halcyn", "Northwind"]);
    expect(await companyRow(companyId)).toEqual(before);
    expect(before).toMatchObject({ name: "Halcyn", dealStage: "term_sheet", sourcePersonId: paul });
    expect(await personRow(marc)).toMatchObject({ company: "Halcyn", companyId });
    const moved = await personRow(priya);
    expect(moved.company).toBe("Northwind");
    expect(moved.companyId).not.toBe(companyId);
    expect(await companyRow(moved.companyId!)).toMatchObject({ name: "Northwind", dealStage: null });
  });

  it("a changed name with no word on which is a move, as it always was: nothing is renamed by guessing", async () => {
    const { priya, companyId, before } = await halcyn();
    await edit(priya, { company: "Halcyon" });
    expect(await namesOf()).toEqual(["Halcyn", "Halcyon"]);
    expect(await companyRow(companyId)).toEqual(before);
    expect((await personRow(priya)).companyId).not.toBe(companyId);
  });

  it("a rename onto a name another company holds is refused in the company form's words, and nothing is saved", async () => {
    const { priya, companyId, before } = await halcyn();
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    const archived = await createPerson({ fullName: "Kofi Mensah", company: "Tallybook" });
    await archiveCompany((await personRow(archived.id)).companyId!);

    await expect(edit(priya, { title: "Founder", company: "NORTHWIND", companyChange: "rename" })).rejects.toThrow("You already have a company called Northwind.");
    await expect(edit(priya, { company: "tallybook", companyChange: "rename" })).rejects.toThrow(
      "You already have a company called Tallybook. It is archived: restore it to use it again.",
    );
    expect(await companyRow(companyId)).toEqual(before);
    // The rest of the form was not saved either.
    expect(await personRow(priya)).toMatchObject({ company: "Halcyn", companyId, title: "CEO" });
  });

  it("a change of case alone is applied by a rename, and kept as the company spells it without one", async () => {
    const { priya, marc, companyId } = await halcyn();
    await edit(priya, { company: "HALCYN" });
    expect(await personRow(priya)).toMatchObject({ company: "Halcyn", companyId });

    await edit(priya, { company: "HalCyn", companyChange: "rename" });
    expect(await namesOf()).toEqual(["HalCyn"]);
    expect(await personRow(priya)).toMatchObject({ company: "HalCyn", companyId });
    expect(await personRow(marc)).toMatchObject({ company: "HalCyn", companyId });
  });

  it("a rename works at level 1, before the company form unlocks", async () => {
    const { priya, companyId } = await halcyn();
    await getDb().update(userSettings).set({ level: 1, levelSeen: 1, showAllFeatures: false }).where(eq(userSettings.userId, OWNER));
    expect((await ownerFeatures(OWNER)).dealFlow).toBe(false);

    await edit(priya, { company: "Halcyon", companyChange: "rename" });
    expect(await companyRow(companyId)).toMatchObject({ name: "Halcyon", dealStage: "term_sheet" });
  });

  it("a rename for someone with no company, or with the company cleared, links as usual", async () => {
    const { id } = await createPerson({ fullName: "Priya Shah" });
    await edit(id, { company: "Halcyon", companyChange: "rename" });
    expect(await namesOf()).toEqual(["Halcyon"]);
    const { companyId } = await personRow(id);

    await edit(id, { company: "", companyChange: "rename" });
    expect(await personRow(id)).toMatchObject({ company: null, companyId: null });
    expect((await companyRow(companyId!)).name).toBe("Halcyon");
  });

  it("a form opened before the company was renamed elsewhere leaves the person where they are", async () => {
    const { priya, marc, companyId } = await halcyn();
    // Another tab renames the company from Marc's form; this form still says Halcyn and only the title changes.
    await updatePerson(marc, { fullName: "Marc Olsen", roles: ["operator"], company: "Halcyon", companyChange: "rename", companyWas: "Halcyn" });
    await edit(priya, { company: "Halcyn", companyWas: "Halcyn", title: "Chief executive" });
    expect(await namesOf()).toEqual(["Halcyon"]);
    expect(await personRow(priya)).toMatchObject({ company: "Halcyon", companyId, title: "Chief executive" });
    // Untouched, a form still says what an Other company is: the roles are read all the same.
    const una = await createPerson({ fullName: "Una Reed", company: "Tidewater" });
    await updatePerson(una.id, { fullName: "Una Reed", company: "Tidewater", companyWas: "Tidewater", roles: ["founder"] });
    expect((await companyRow((await personRow(una.id)).companyId!)).kind).toBe("startup");
    // Clearing the box is a change, and unlinks as ever.
    await edit(priya, { company: "", companyWas: "Halcyon" });
    expect(await personRow(priya)).toMatchObject({ company: null, companyId: null });
  });

  it("a rename asked for on a form that is out of date is refused, not given to the company they moved to", async () => {
    const { priya, companyId } = await halcyn();
    await createPerson({ fullName: "Ines Duarte", company: "Northwind", roles: ["founder"] });
    await edit(priya, { company: "Northwind", companyWas: "Halcyn" });
    await expect(edit(priya, { company: "Halcyon", companyChange: "rename", companyWas: "Halcyn", title: "Chair" })).rejects.toThrow(
      "Priya Shah's company has changed since you opened this page. Reload it to see where they are.",
    );
    expect(await namesOf()).toEqual(["Halcyn", "Northwind"]);
    expect((await companyRow(companyId)).name).toBe("Halcyn");
    expect((await personRow(priya)).title).toBe("CEO");
  });

  it("knows the deal a move would leave with nobody attached", async () => {
    const { priya, marc, companyId } = await halcyn();
    expect(await dealLeftBehind(priya)).toBeNull();
    await archivePerson(marc);
    expect(await dealLeftBehind(priya)).toEqual({ company: "Halcyn", stage: "term_sheet" });
    await setDealStage(companyId, "passed");
    expect(await dealLeftBehind(priya)).toBeNull();
    await setDealStage(companyId, "met");
    actAs(OTHER);
    expect(await dealLeftBehind(priya)).toBeNull();
  });

  it("nobody renames another owner's company through a person", async () => {
    const { priya, companyId, before } = await halcyn();
    actAs(OTHER);
    await expect(updatePerson(priya, { fullName: "Hijack", company: "Shell Co", companyChange: "rename" })).rejects.toThrow("Person not found");
    expect(await companiesOf(OTHER)).toEqual([]);
    actAs(OWNER);
    expect(await companyRow(companyId)).toEqual(before);
  });

  it("the names offered in the Company box are the owner's own, archived ones marked", async () => {
    const { companyId } = await halcyn();
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    await archiveCompany(companyId);
    actAs(OTHER);
    await createPerson({ fullName: "Marc Olsen", company: "Elsewhere" });
    actAs(OWNER);
    expect(await listCompanyNames()).toEqual([
      { name: "Halcyn", archived: true },
      { name: "Northwind", archived: false },
    ]);
  });
});

describe("the assistant asks before a company change that would make a second company", () => {
  /** Bind the owner on a fake line with a scripted model. `send` returns what the assistant texted back. */
  async function connect(steps: Parameters<typeof scriptedModel>[0]) {
    const line = new FakeLine();
    const model = scriptedModel(steps);
    const deps = makeDeps(line, model.llm);
    const { code } = await createBindingCode(OWNER, "test", deps.now());
    expect((await text(deps, code)).status).toBe("bound");
    const send = async (body: string): Promise<string[]> => {
      const before = line.sent.length;
      await text(deps, body);
      return line.texts().slice(before);
    };
    return { model, send };
  }
  const actions = () => getDb().select().from(agentActions).orderBy(agentActions.createdAt);

  it("writes nothing and tells the model to ask; a rename then keeps one company with its deal, and undo gives the name back", async () => {
    const { priya, marc, companyId, before } = await halcyn();
    const ASK = "Is Halcyn now called Halcyon, or did Priya move to a different company?";
    const { model, send } = await connect([
      toolCall("update_person", { person_id: shortId(priya), company: "Halcyon" }),
      say(ASK),
      toolCall("update_person", { person_id: shortId(priya), company: "Halcyon", company_change: "rename" }),
      say("Renamed Halcyn to Halcyon."),
    ]);

    expect(await send("Priya's company is spelled Halcyon")).toEqual([ASK]);
    // What the model was told, and that nothing was written.
    expect(toolResults(model.requests[1])).toEqual([
      'Nothing was saved. Priya Shah is at Halcyn, and the owner has no company called Halcyon. Ask the owner which they mean: Halcyn is now called Halcyon (a rename, for everyone there), or Priya Shah moved to Halcyon, a different company. Then call update_person again with company_change "rename" or "move".',
    ]);
    expect(await namesOf()).toEqual(["Halcyn"]);
    expect(await companyRow(companyId)).toEqual(before);
    expect((await actions()).map((a) => [a.tool, a.ok, a.undo])).toEqual([["update_person", false, null]]);

    expect(await send("it's a rename")).toEqual(["Renamed Halcyn to Halcyon."]);
    expect(toolResults(model.requests[3]).at(-1)).toBe(`Updated Priya Shah [${shortId(priya)}]: company. Renamed Halcyn to Halcyon for everyone there.`);
    expect(await namesOf()).toEqual(["Halcyon"]);
    expect(await companyRow(companyId)).toMatchObject({ name: "Halcyon", dealStage: "term_sheet", dealStageSince: before.dealStageSince });
    expect(await personRow(marc)).toMatchObject({ company: "Halcyon", companyId });
    expect((await board())[0]).toMatchObject({ company: "Halcyon", lead: { id: priya } });

    // Undo renames it back: it does not make a second company called Halcyn.
    expect(await send("undo")).toEqual(["Undid: Updated Priya Shah (company); renamed Halcyn to Halcyon."]);
    expect(await namesOf()).toEqual(["Halcyn"]);
    expect(await personRow(priya)).toMatchObject({ company: "Halcyn", companyId });
    expect(await personRow(marc)).toMatchObject({ company: "Halcyn", companyId });
    expect(await companyRow(companyId)).toMatchObject({ name: "Halcyn", dealStage: "term_sheet" });
  });

  it("a move, once the owner says so, leaves the old company and its deal alone", async () => {
    const { priya, companyId, before } = await halcyn();
    const { send } = await connect([
      toolCall("update_person", { person_id: shortId(priya), company: "Northwind", company_change: "move" }),
      say("Moved Priya to Northwind."),
    ]);

    expect(await send("Priya left Halcyn, she's at Northwind now")).toEqual(["Moved Priya to Northwind."]);
    expect(await namesOf()).toEqual(["Halcyn", "Northwind"]);
    expect(await companyRow(companyId)).toEqual(before);
    expect((await personRow(priya)).company).toBe("Northwind");

    expect(await send("undo")).toEqual(["Undid: Updated Priya Shah (company)."]);
    expect(await personRow(priya)).toMatchObject({ company: "Halcyn", companyId });
  });

  it("no question when nothing new would be made: a company the owner has, the same one in lower case, or a first company", async () => {
    const { priya, companyId } = await halcyn();
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    const loose = await createPerson({ fullName: "Kofi Mensah" });
    const { send } = await connect([
      toolCall("update_person", { person_id: shortId(priya), company: "halcyn" }),
      say("Noted."),
      toolCall("update_person", { person_id: shortId(loose.id), company: "Tallybook" }),
      say("Added."),
      toolCall("update_person", { person_id: shortId(priya), company: "northwind" }),
      say("Moved."),
    ]);

    // A text in lower case is not a new spelling for everyone.
    expect(await send("priya is still at halcyn")).toEqual(["Noted."]);
    expect(await companyRow(companyId)).toMatchObject({ name: "Halcyn" });
    expect(await send("Kofi is at Tallybook")).toEqual(["Added."]);
    expect(await send("priya joined northwind")).toEqual(["Moved."]);
    expect(await namesOf()).toEqual(["Halcyn", "Northwind", "Tallybook"]);
    expect((await personRow(priya)).company).toBe("Northwind");
    expect((await actions()).map((a) => a.ok)).toEqual([true, true, true]);
  });

  it("a rename onto a company the owner already has is refused with what to do instead", async () => {
    const { priya, companyId, before } = await halcyn();
    await createPerson({ fullName: "Ines Duarte", company: "Northwind" });
    const { model, send } = await connect([
      toolCall("update_person", { person_id: shortId(priya), company: "Northwind", company_change: "rename" }),
      say("You already have a Northwind. Did Priya move there?"),
    ]);

    await send("Halcyn is called Northwind now");
    expect(toolResults(model.requests[1])).toEqual([
      'Nothing was saved. The owner already has a company called Northwind, so Halcyn cannot take that name. If Priya Shah now works at Northwind, call update_person again with company_change "move".',
    ]);
    expect(await companyRow(companyId)).toEqual(before);
    expect(await personRow(priya)).toMatchObject({ company: "Halcyn", companyId });
  });

  it("a change of spacing alone is a correction: renamed without a question", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "HalcyonAI", roles: ["founder"] });
    const { companyId } = await personRow(priya.id);
    const { send } = await connect([toolCall("update_person", { person_id: shortId(priya.id), company: "Halcyon AI" }), say("Fixed.")]);

    expect(await send("it's Halcyon AI, two words")).toEqual(["Fixed."]);
    expect(await namesOf()).toEqual(["Halcyon AI"]);
    expect(await personRow(priya.id)).toMatchObject({ company: "Halcyon AI", companyId });
  });

  it("a hurried spelling, lower case and run together, renames nothing and makes no second company", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyon AI", roles: ["founder"] });
    const marc = await createPerson({ fullName: "Marc Olsen", company: "Halcyon AI", roles: ["operator"] });
    const { send, model } = await connect([
      toolCall("update_person", { person_id: shortId(priya.id), company: "halcyonai", title: "CEO" }),
      say("Done."),
      toolCall("update_person", { person_id: shortId(priya.id), company: "halcyonai" }),
      say("Already there."),
    ]);
    expect(await send("priya is ceo at halcyonai")).toEqual(["Done."]);
    expect(await send("priya is at halcyonai")).toEqual(["Already there."]);
    expect(await namesOf()).toEqual(["Halcyon AI"]);
    expect(await personRow(priya.id)).toMatchObject({ company: "Halcyon AI", title: "CEO" });
    expect((await personRow(marc.id)).company).toBe("Halcyon AI");
    const results = model.requests.flatMap((r) => toolResults(r));
    expect(results.some((r) => r.startsWith("Updated Priya Shah") && r.endsWith(": title."))).toBe(true);
    expect(results.at(-1)).toBe("Priya Shah is already at Halcyon AI; nothing changed.");
  });

  it("says when a move leaves a deal with nobody attached", async () => {
    const priya = await createPerson({ fullName: "Priya Shah", company: "Halcyn", roles: ["founder"] });
    await createPerson({ fullName: "Marc Olsen", company: "Halcyon", roles: ["operator"] });
    await setDealStage((await personRow(priya.id)).companyId!, "term_sheet");
    const { send, model } = await connect([toolCall("update_person", { person_id: shortId(priya.id), company: "Halcyon" }), say("Moved.")]);
    await send("priya is at Halcyon");
    expect(model.requests.flatMap((r) => toolResults(r))[0]).toContain("Halcyn's deal (Term sheet) stays there with nobody attached now.");
  });
});
