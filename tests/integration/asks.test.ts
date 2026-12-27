import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, people } from "@/db/schema";
import type { CandidateState, Role } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import { addCandidate, closeAsk, createAsk, removeCandidate, reopenAsk, setCandidateState, updateAsk } from "@/server/actions/asks";
import { attempt } from "@/server/actions/attempt";
import { archiveCompany, markPassTold, setDealStage } from "@/server/actions/companies";
import { logInteraction } from "@/server/actions/interactions";
import { archivePerson, createPerson, mergePeople } from "@/server/actions/people";
import { setShowAllFeatures } from "@/server/actions/progress";
import { updateSettings } from "@/server/actions/settings";
import { getDashboard } from "@/server/queries/dashboard";
import { thisWeek } from "@/server/queries/next-steps";
import { getPerson } from "@/server/queries/person";
import { ownerFeatures, progressStats } from "@/server/queries/progress";
import { actAs, resetDb, teardownDb } from "./helpers";

/**
 * Spec 0008 sections 1 and 3 through the real actions and the real loader:
 * asks and who might help (PS-1, PS-4), the intro that moves a candidate
 * (PS-5), and the steps each person carries (PS-2).
 */

const OWNER = "asks-user";
const OTHER = "asks-other";
const DAY_MS = 86_400_000;

let now: Date;
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: "UTC", defaultCadences: {} });
  await setShowAllFeatures(true);
  now = new Date();
});
afterAll(teardownDb);

async function person(fullName: string, company: string | null, roles: Role[]): Promise<{ id: string; companyId: string }> {
  const { id } = await createPerson({ fullName, company, roles });
  const [row] = await getDb().select({ companyId: people.companyId }).from(people).where(eq(people.id, id));
  return { id, companyId: row.companyId ?? "" };
}
const askRow = async (id: string) => (await getDb().select().from(asks).where(eq(asks.id, id)))[0];
const candRow = async (id: string) => (await getDb().select().from(askCandidates).where(eq(askCandidates.id, id)))[0];
const refused = async (fn: () => Promise<unknown>) => {
  const r = await attempt(fn);
  return r.ok ? null : r.error;
};
/** Okapi, a portfolio company led by Raj, with one ask taken on `daysBack` days ago. */
async function okapi(daysBack = 0) {
  const raj = await person("Raj Mehta", "Okapi", ["founder"]);
  await setDealStage(raj.companyId, "won");
  const { id: askId } = await createAsk({ companyId: raj.companyId, kind: "hire", title: "VP Sales" });
  if (daysBack) await getDb().update(asks).set({ openedAt: ago(daysBack) }).where(eq(asks.id, askId));
  return { raj, askId, companyId: raj.companyId };
}
/** Put `personId` forward, as if `daysBack` days ago, at `state`. */
async function forward(askId: string, personId: string, state: CandidateState = "idea", daysBack = 0): Promise<string> {
  const { id } = await addCandidate(askId, personId);
  await getDb().update(askCandidates).set({ state, stateSince: ago(daysBack) }).where(eq(askCandidates.id, id));
  return id;
}
const week = async () => thisWeek(await getDashboard(undefined, now), await ownerFeatures(OWNER), now);
const askStep = async (personId: string): Promise<NextStep | undefined> => ((await week()).steps.get(personId) ?? []).find((s) => s.kind === "ask");

describe("PS-1: an ask is taken on, edited, closed and reopened", () => {
  it("on a portfolio company or a startup, and nowhere else", async () => {
    const { askId, companyId } = await okapi();
    expect(await askRow(askId)).toMatchObject({ companyId, kind: "hire", title: "VP Sales", detail: null, status: "open", closedAt: null });

    const lou = await person("Lou Lane", "Loom Labs", ["founder"]);
    expect((await createAsk({ companyId: lou.companyId, kind: "customer", title: "A design partner in logistics", detail: "  Mid-market 3PLs  " })).id).toBeTruthy();

    const leo = await person("Leo Park", "Northstar Ventures", ["co_investor"]);
    expect(await refused(() => createAsk({ companyId: leo.companyId, kind: "other", title: "Anything" }))).toBe(
      "An ask belongs to a startup or a portfolio company, and Northstar Ventures is down as Investor. Change that on the company first.",
    );
    await archiveCompany(lou.companyId);
    expect(await refused(() => createAsk({ companyId: lou.companyId, kind: "hire", title: "CTO" }))).toBe("Loom Labs is archived. Restore it to take on an ask.");
    expect(await refused(() => createAsk({ companyId, kind: "hire", title: "   " }))).toBe("Say what they need, in a few words");
  });

  it("edits, closes as done or dropped, and reopens with the day it was taken on kept", async () => {
    const { askId } = await okapi(20);
    await updateAsk(askId, { kind: "hire", title: "VP Sales, enterprise", detail: "Has sold to warehouses" });
    expect(await askRow(askId)).toMatchObject({ title: "VP Sales, enterprise", detail: "Has sold to warehouses" });

    await closeAsk(askId, "done");
    const closed = await askRow(askId);
    expect(closed.status).toBe("done");
    expect(closed.closedAt).toBeInstanceOf(Date);
    // Correcting the outcome keeps the day it closed.
    await closeAsk(askId, "dropped");
    expect(await askRow(askId)).toMatchObject({ status: "dropped", closedAt: closed.closedAt });

    await reopenAsk(askId);
    const open = await askRow(askId);
    expect(open).toMatchObject({ status: "open", closedAt: null });
    expect(Math.round((now.getTime() - open.openedAt.getTime()) / DAY_MS)).toBe(20);
  });

  it("another owner can never read or change it", async () => {
    const { askId, companyId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const candidateId = await forward(askId, ines.id);

    actAs(OTHER);
    await setShowAllFeatures(true);
    const theirs = await person("Their Person", "Their Co", ["operator"]);
    expect(await refused(() => createAsk({ companyId, kind: "hire", title: "Sneak" }))).toBe("Company not found");
    expect(await refused(() => updateAsk(askId, { kind: "hire", title: "Sneak" }))).toBe("Ask not found");
    expect(await refused(() => closeAsk(askId, "done"))).toBe("Ask not found");
    expect(await refused(() => reopenAsk(askId))).toBe("Ask not found");
    expect(await refused(() => addCandidate(askId, theirs.id))).toBe("Ask not found");
    expect(await setCandidateState(candidateId, "idea", "asked")).toEqual({ moved: false, state: null });
    expect(await removeCandidate(candidateId)).toEqual({ removed: false, state: null });

    actAs(OWNER);
    expect(await askRow(askId)).toMatchObject({ title: "VP Sales", status: "open" });
    expect(await candRow(candidateId)).toMatchObject({ state: "idea" });
    // Nor can the owner put someone else's person forward.
    expect(await refused(() => addCandidate(askId, theirs.id))).toBe("Person not found");
  });
});

describe("who is put forward", () => {
  it("one row per ask and person; nobody at the company, nobody archived, nothing on a closed ask", async () => {
    const { askId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const first = await addCandidate(askId, ines.id, "  Ran sales at Northwind  ");
    expect(await candRow(first.id)).toMatchObject({ state: "idea", note: "Ran sales at Northwind", introducedAt: null });
    // Twice changes nothing, least of all the state they have reached.
    await setCandidateState(first.id, "idea", "asked");
    expect(await addCandidate(askId, ines.id)).toEqual(first);
    expect(await candRow(first.id)).toMatchObject({ state: "asked", note: "Ran sales at Northwind" });

    const colleague = await person("Kim Okapi", "Okapi", ["operator"]);
    expect(await refused(() => addCandidate(askId, colleague.id))).toBe("Kim Okapi works at Okapi. An ask is for someone outside the company.");
    const gone = await person("Gone Person", null, ["operator"]);
    await archivePerson(gone.id);
    expect(await refused(() => addCandidate(askId, gone.id))).toBe("Gone Person is archived. Restore them to put them forward.");

    await closeAsk(askId, "done");
    const late = await person("Late Person", null, ["operator"]);
    expect(await refused(() => addCandidate(askId, late.id))).toBe('"VP Sales" is closed. Reopen it to add someone.');
    // Closing leaves the candidates as the record of who was asked.
    expect(await candRow(first.id)).toMatchObject({ state: "asked" });
  });

  it("PS-4: a stale one-tap move changes nothing, and says where they are now", async () => {
    const { askId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const { id } = await addCandidate(askId, ines.id);
    expect(await setCandidateState(id, "idea", "asked")).toEqual({ moved: true, state: "asked" });
    const since = (await candRow(id)).stateSince;
    // The other tab still shows Idea.
    expect(await setCandidateState(id, "idea", "asked")).toEqual({ moved: false, state: "asked" });
    expect(await setCandidateState(id, "idea", "no_fit")).toEqual({ moved: false, state: "asked" });
    expect((await candRow(id)).stateSince).toEqual(since);
    // "Remove" was on that page too: they have been asked, so they stay.
    expect(await removeCandidate(id)).toEqual({ removed: false, state: "asked" });
    expect((await candRow(id)).state).toBe("asked");
    await setCandidateState(id, "asked", "idea");
    expect(await removeCandidate(id)).toEqual({ removed: true, state: null });
    expect(await setCandidateState(id, "idea", "asked")).toEqual({ moved: false, state: null });
  });

  it("the day the intro was made is set once, kept as they move on, and cleared by a step back", async () => {
    const { askId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const { id } = await addCandidate(askId, ines.id);
    await setCandidateState(id, "idea", "introduced");
    const made = (await candRow(id)).introducedAt;
    expect(made).toBeInstanceOf(Date);
    await setCandidateState(id, "introduced", "helped");
    expect((await candRow(id)).introducedAt).toEqual(made);
    await setCandidateState(id, "helped", "no_fit");
    expect((await candRow(id)).introducedAt).toEqual(made);
    await setCandidateState(id, "no_fit", "asked");
    expect((await candRow(id)).introducedAt).toBeNull();
    // Someone who never got an intro and was not a fit has no intro to count.
    await setCandidateState(id, "asked", "no_fit");
    expect((await candRow(id)).introducedAt).toBeNull();
  });
});

describe("no fit, and the way back (spec 0008 section 9)", () => {
  it("someone introduced and ruled out by mistake goes back to the day of the intro", async () => {
    const { askId } = await okapi(30);
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const id = await forward(askId, ines.id, "introduced", 9);
    await getDb().update(askCandidates).set({ introducedAt: ago(9) }).where(eq(askCandidates.id, id));
    await setCandidateState(id, "introduced", "no_fit");
    expect(await setCandidateState(id, "no_fit", "introduced")).toEqual({ moved: true, state: "introduced" });
    expect(await candRow(id)).toMatchObject({ state: "introduced", stateSince: ago(9), introducedAt: ago(9) });
  });

  it("an intro logged for someone ruled out puts them back in play, but not when it is the intro that did not fit", async () => {
    const { raj, askId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const kay = await person("Kay Ito", "Fernway", ["operator"]);
    const changedMind = await forward(askId, ines.id, "no_fit", 5);
    const met = await forward(askId, kay.id, "no_fit", 1);
    await getDb().update(askCandidates).set({ introducedAt: ago(8) }).where(eq(askCandidates.id, met));
    expect((await logInteraction({ personId: ines.id, type: "intro", summary: "Ines met Raj after all", introducedPersonId: raj.id })).introduced).toMatchObject([{ candidateId: changedMind, from: "no_fit" }]);
    expect((await candRow(changedMind)).state).toBe("introduced");
    expect((await logInteraction({ personId: kay.id, type: "intro", summary: "Written up late", introducedPersonId: raj.id, occurredAt: ago(8) })).introduced).toBeUndefined();
    expect(await candRow(met)).toMatchObject({ state: "no_fit", introducedAt: ago(8) });
  });
});

describe("merging two records of one person", () => {
  it("keeps who was put forward, and the record that got further when both were", async () => {
    const { askId, companyId } = await okapi();
    const { id: second } = await createAsk({ companyId, kind: "customer", title: "A pilot customer" });
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const twin = await person("I. Duarte", "Northwind", ["operator"]);
    await forward(askId, ines.id, "idea");
    const further = await forward(askId, twin.id, "introduced");
    const only = await forward(second, twin.id, "asked");
    await mergePeople(ines.id, twin.id);
    const rows = await getDb().select().from(askCandidates).orderBy(askCandidates.id);
    expect(rows.map((r) => [r.id, r.personId, r.state]).sort()).toEqual([[further, ines.id, "introduced"], [only, ines.id, "asked"]].sort());
  });
});

describe("PS-5: an intro logged is an intro made", () => {
  it("between a candidate and anyone at the company, in either direction, dated when it happened", async () => {
    const { raj, askId, companyId } = await okapi();
    const cfo = await person("Kim Okapi", "Okapi", ["operator"]);
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const kenji = await person("Kenji Watanabe", "Hollin", ["corporate"]);
    const bystander = await person("Bea Stander", "Elsewhere", ["operator"]);
    const inesId = await forward(askId, ines.id, "asked", 6);
    const kenjiId = await forward(askId, kenji.id, "idea", 1);
    const beaId = await forward(askId, bystander.id, "idea", 1);

    // Logged on the candidate, naming the founder.
    const first = await logInteraction({ personId: ines.id, type: "intro", summary: "Introduced Ines to Raj", introducedPersonId: raj.id, occurredAt: ago(2) });
    expect(first.introduced).toMatchObject([{ candidateId: inesId, companyId, from: "asked", name: "Ines Duarte", company: "Okapi", title: "VP Sales" }]);
    const moved = await candRow(inesId);
    expect(moved.state).toBe("introduced");
    expect(Math.round((now.getTime() - moved.stateSince.getTime()) / DAY_MS)).toBe(2);
    expect(moved.introducedAt).toEqual(moved.stateSince);

    // Logged on a colleague of the founder, naming the candidate.
    const second = await logInteraction({ personId: cfo.id, type: "intro", summary: "Introduced Kim to Kenji", introducedPersonId: kenji.id });
    expect(second.introduced).toMatchObject([{ candidateId: kenjiId, companyId, from: "idea" }]);
    expect((await candRow(kenjiId)).state).toBe("introduced");

    // Anything else moves nobody: a call, or an intro between two outsiders.
    expect((await logInteraction({ personId: bystander.id, type: "call", summary: "Caught up" })).introduced).toBeUndefined();
    expect((await logInteraction({ personId: bystander.id, type: "intro", summary: "Bea met Ines", introducedPersonId: ines.id })).introduced).toBeUndefined();
    expect((await candRow(beaId)).state).toBe("idea");
  });

  it("moves nobody on a closed ask, and nobody already past the intro", async () => {
    const { raj, askId } = await okapi();
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const helped = await forward(askId, ines.id, "helped", 9);
    expect((await logInteraction({ personId: ines.id, type: "intro", summary: "Again", introducedPersonId: raj.id })).introduced).toBeUndefined();
    expect((await candRow(helped)).state).toBe("helped");

    const kenji = await person("Kenji Watanabe", "Hollin", ["corporate"]);
    const idea = await forward(askId, kenji.id);
    await closeAsk(askId, "dropped");
    expect((await logInteraction({ personId: kenji.id, type: "intro", summary: "Kenji met Raj", introducedPersonId: raj.id })).introduced).toBeUndefined();
    expect((await candRow(idea)).state).toBe("idea");
  });

  it("the founder is asked how it went 14 days later, and not after a conversation with them", async () => {
    const { raj, askId } = await okapi(30);
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    await forward(askId, ines.id, "asked", 20);
    await logInteraction({ personId: ines.id, type: "intro", summary: "Introduced Ines to Raj", introducedPersonId: raj.id, occurredAt: ago(15) });
    expect(await askStep(raj.id)).toMatchObject({ title: "Ask Raj how it went with Ines", why: "You introduced them 15 days ago.", urgency: "soon", score: 62, askId });
    // Nothing is asked of Ines any more.
    expect(await askStep(ines.id)).toBeUndefined();

    await logInteraction({ personId: raj.id, type: "call", summary: "Ines is a strong maybe", occurredAt: ago(3) });
    expect(await askStep(raj.id)).toBeUndefined();
  });
});

describe("PS-5: the owner's own intro introduced nobody to the owner", () => {
  const titles = async (id: string) => ((await week()).steps.get(id) ?? []).map((s) => s.title);
  const counts = async (id: string) => {
    const p = await getPerson(id);
    return [p!.introsGiven, p!.introsReceived];
  };

  it("in either direction, and whether or not it was tapped as made first: no intro to follow up, nobody to thank", async () => {
    const { raj, askId } = await okapi(30);
    await logInteraction({ personId: raj.id, type: "call", summary: "Board prep", occurredAt: ago(25) });
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const kenji = await person("Kenji Watanabe", "Hollin", ["corporate"]);
    await forward(askId, ines.id, "asked", 20);
    await forward(askId, kenji.id, "introduced", 15);
    await logInteraction({ personId: ines.id, type: "intro", summary: "Introduced Ines to Raj", introducedPersonId: raj.id, occurredAt: ago(15) });
    await logInteraction({ personId: raj.id, type: "intro", summary: "Introduced Raj to Kenji", introducedPersonId: kenji.id, occurredAt: ago(15) });
    for (const p of [raj, ines, kenji]) {
      expect((await titles(p.id)).filter((t) => /intro|Thank/.test(t))).toEqual([]);
      expect(await counts(p.id)).toEqual([0, 0]);
    }
    expect((await titles(raj.id))[0]).toMatch(/^Ask Raj how it went with /);
  });

  it("sends nobody a deal: a startup you are helping keeps its stage and has no source", async () => {
    const lou = await person("Lou Lane", "Loom Labs", ["founder"]);
    const { id: askId } = await createAsk({ companyId: lou.companyId, kind: "hire", title: "VP Sales" });
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    await forward(askId, ines.id, "asked", 1);
    const before = (await getDb().select().from(companies).where(eq(companies.id, lou.companyId)))[0];
    const logged = await logInteraction({ personId: ines.id, type: "intro", summary: "Introduced Ines to Lou", introducedPersonId: lou.id });
    expect(logged.sourced).toBeUndefined();
    expect(logged.introduced).toHaveLength(1);
    const after = (await getDb().select().from(companies).where(eq(companies.id, lou.companyId)))[0];
    expect([after.sourcePersonId, after.dealStage]).toEqual([null, before.dealStage]);
  });

  it("someone on no ask who introduces you to a founder still did", async () => {
    const { raj } = await okapi();
    const paul = await person("Paul Okafor", "Elsewhere", ["deal_source"]);
    await logInteraction({ personId: paul.id, type: "intro", summary: "Paul introduced Raj", introducedPersonId: raj.id, occurredAt: ago(2) });
    expect(await titles(raj.id)).toContain("Follow up on Paul's intro");
    expect([await counts(paul.id), await counts(raj.id)]).toEqual([[1, 0], [0, 1]]);
  });
});

describe("PS-2: the steps asks give, through the loader", () => {
  it("a founder who hasn't heard it's a pass hears that first; then the ask speaks again", async () => {
    const amara = await person("Amara Obi", "Marlow Bio", ["founder"]);
    const { id: askId } = await createAsk({ companyId: amara.companyId, kind: "customer", title: "A health system" });
    await getDb().update(asks).set({ openedAt: ago(20) }).where(eq(asks.id, askId));
    await setDealStage(amara.companyId, "passed");
    await getDb().update(companies).set({ dealStageSince: ago(4) }).where(eq(companies.id, amara.companyId));
    const steps = (await week()).steps.get(amara.id)!;
    expect(steps[0].title).toBe("Tell Amara it's a pass, and why");
    expect(steps.some((s) => s.kind === "ask")).toBe(false);
    await markPassTold(amara.companyId);
    expect(await askStep(amara.id)).toMatchObject({ title: "Find someone for Marlow Bio: A health system" });
  });

  it("the lead contact is told to find someone; each person thought of is asked, then chased", async () => {
    const { raj, askId, companyId } = await okapi(5);
    expect(await askStep(raj.id)).toEqual({
      kind: "ask",
      askId,
      companyId,
      company: "Okapi",
      title: "Find someone for Okapi: VP Sales",
      why: "You took this on 5 days ago; nobody suggested yet.",
      urgency: "soon",
      score: 57,
      findSomeone: true,
    });

    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    const candidateId = await forward(askId, ines.id, "idea", 3);
    // Someone is in play: the founder's step goes, and Ines carries hers.
    expect(await askStep(raj.id)).toBeUndefined();
    expect(await askStep(ines.id)).toEqual({
      kind: "ask",
      askId,
      companyId,
      company: "Okapi",
      title: "Ask Ines if they're open to meeting Okapi",
      why: "For Okapi: VP Sales.",
      urgency: "soon",
      score: 61,
      candidate: { id: candidateId, from: "idea", to: "asked" },
    });

    await getDb().update(askCandidates).set({ state: "asked", stateSince: ago(6) }).where(eq(askCandidates.id, candidateId));
    expect(await askStep(ines.id)).toMatchObject({ title: "Hear back from Ines about Okapi", why: "You asked 6 days ago." });

    // They have spoken since: the intro is what is left.
    await logInteraction({ personId: ines.id, type: "call", summary: "Happy to meet them", occurredAt: ago(2) });
    expect(await askStep(ines.id)).toMatchObject({ title: "Introduce Ines to Okapi", candidate: { id: candidateId, from: "asked", to: "introduced" } });

    // Not a fit: nobody is in play again, and the founder's step returns, without saying nobody was suggested.
    await setCandidateState(candidateId, "asked", "no_fit");
    expect(await askStep(ines.id)).toBeUndefined();
    expect(await askStep(raj.id)).toMatchObject({ title: "Find someone for Okapi: VP Sales", why: "You took this on 5 days ago; nobody suggested so far was a fit." });
  });

  it("someone who joins the asking company is not asked whether they'd meet it", async () => {
    const { askId, companyId } = await okapi(5);
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    await forward(askId, ines.id, "idea", 3);
    expect(await askStep(ines.id)).toBeDefined();
    await getDb().update(people).set({ companyId, company: "Okapi" }).where(eq(people.id, ines.id));
    expect(await askStep(ines.id)).toBeUndefined();
  });

  it("a closed ask, an archived company and an archived candidate ask nothing", async () => {
    const { raj, askId, companyId } = await okapi(20);
    const ines = await person("Ines Duarte", "Northwind", ["operator"]);
    await forward(askId, ines.id, "idea", 5);
    expect(await askStep(ines.id)).toBeDefined();

    // An archived candidate is nobody's candidate: the founder's step is back.
    await archivePerson(ines.id);
    expect(await askStep(raj.id)).toMatchObject({ title: "Find someone for Okapi: VP Sales", urgency: "now", score: 67 });

    await closeAsk(askId, "done");
    expect(await askStep(raj.id)).toBeUndefined();
    await reopenAsk(askId);
    expect(await askStep(raj.id)).toBeDefined();
    await archiveCompany(companyId);
    expect(await askStep(raj.id)).toBeUndefined();
  });

  it("the step belongs to the company's lead contact and nobody else there", async () => {
    const { raj } = await okapi(20);
    const cfo = await person("Kim Okapi", "Okapi", ["operator"]);
    expect(await askStep(raj.id)).toBeDefined();
    expect(await askStep(cfo.id)).toBeUndefined();
  });

  it("without the portfolio tools no ask step appears", async () => {
    const { raj } = await okapi(20);
    await setShowAllFeatures(false);
    expect((await ownerFeatures(OWNER)).portfolio).toBe(false);
    expect(await askStep(raj.id)).toBeUndefined();
  });

  it("a portfolio founder's reach-out asks what the company needs", async () => {
    const raj = await person("Raj Mehta", "Okapi", ["founder"]);
    await setDealStage(raj.companyId, "won");
    expect((await getDb().select({ kind: companies.kind }).from(companies).where(eq(companies.id, raj.companyId)))[0].kind).toBe("portfolio");
    const steps = (await week()).steps.get(raj.id) ?? [];
    expect(steps[0]).toMatchObject({ kind: "first_contact", title: "Ask what Okapi needs first" });
  });
});

describe("the ramp", () => {
  it("an ask taken on counts toward level 6's first goal", async () => {
    expect((await progressStats(OWNER)).fundSignals).toBe(0);
    await okapi();
    expect((await progressStats(OWNER)).fundSignals).toBe(1);
  });
});
