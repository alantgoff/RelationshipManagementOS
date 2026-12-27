import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { companies, dealMoves } from "@/db/schema";
import { undoCompany } from "@/agent/company-undo";
import { dealState } from "@/agent/company-tools";
import { advanceDealStage, clearDeal, createCompany, setDealStage } from "@/server/actions/companies";
import { readRecord } from "@/server/actions/intelligence";
import { logInteraction } from "@/server/actions/interactions";
import { addCandidate, closeAsk, createAsk } from "@/server/actions/asks";
import { createPerson } from "@/server/actions/people";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/** Spec 0009 section 3: a deal's stage history (IN-9), and what the panel is given (IN-8). */

const OWNER = "record-user";

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
});
afterAll(teardownDb);

const startup = async (name: string) => (await createCompany({ name, kind: "startup" })).id;
const row = async (id: string) => (await getDb().select().from(companies).where(eq(companies.id, id)))[0];
const moves = async (id: string) => (await getDb().select().from(dealMoves).where(eq(dealMoves.companyId, id)).orderBy(asc(dealMoves.at))).map((m) => m.stage);

it("IN-9: every change of stage adds one move, dated by the deal's own clock; the same stage again adds none", async () => {
  const id = await startup("Halcyon");
  await setDealStage(id, "new");
  await setDealStage(id, "new");
  await advanceDealStage(id, "new", "met");
  await advanceDealStage(id, "new", "met");
  await setDealStage(id, "passed", { passReason: "Too early" });
  await setDealStage(id, "passed", { passReason: "Too crowded" });
  expect(await moves(id)).toEqual(["new", "met", "passed"]);
  const [last] = (await getDb().select().from(dealMoves).where(eq(dealMoves.companyId, id)).orderBy(asc(dealMoves.at))).slice(-1);
  expect(last.at).toEqual((await row(id)).dealStageSince);
  await clearDeal(id);
  await clearDeal(id);
  expect(await moves(id)).toEqual(["new", "met", "passed", null]);
});

it("IN-9: an intro that starts a deal is its first move, on the day of the intro", async () => {
  const id = await startup("Saltmarsh");
  const { id: jules } = await createPerson({ fullName: "Jules", roles: ["founder"], company: "Saltmarsh" });
  const { id: paul } = await createPerson({ fullName: "Paul", roles: ["deal_source"] });
  const at = daysAgo(12);
  await logInteraction({ personId: paul, type: "intro", summary: "Meet Jules", occurredAt: at, introducedPersonId: jules });
  const [move] = await getDb().select().from(dealMoves).where(eq(dealMoves.companyId, id));
  expect(move).toMatchObject({ stage: "new", at });
});

it("IN-9: undoing the assistant's move takes it out of the history", async () => {
  const id = await startup("Corvid");
  await setDealStage(id, "new");
  const before = dealState(await row(id));
  await setDealStage(id, "diligence");
  const after = dealState(await row(id));
  expect(await undoCompany({ kind: "restore_deal", id, before, after }, OWNER)).toBeNull();
  expect(await moves(id)).toEqual(["new"]);
});

it("IN-8: a deal's panel holds its facts, who is there, its links and its whole history, newest first", async () => {
  const id = await startup("Okapi");
  const { id: raj } = await createPerson({ fullName: "Raj Mehta", roles: ["founder"], company: "Okapi", title: "CEO", notes: "Prefers a text" });
  const { id: paul } = await createPerson({ fullName: "Paul Reyes", roles: ["deal_source"] });
  await logInteraction({ personId: paul, type: "intro", summary: "Paul's intro", occurredAt: daysAgo(20), introducedPersonId: raj });
  await logInteraction({ personId: raj, type: "call", summary: "First call", notes: "Two pilots signed", occurredAt: daysAgo(9), followUps: [{ description: "Send feedback" }] });
  await setDealStage(id, "met");
  const { id: ask } = await createAsk({ companyId: id, kind: "hire", title: "VP Sales" });
  await addCandidate(ask, paul);
  await closeAsk(ask, "done");

  const deal = (await readRecord(`deal:${id}`))!;
  expect(deal).toMatchObject({ type: "deal", title: "Okapi deal", subtitle: "Raj Mehta", href: `/companies/${id}`, editHref: `/companies/${id}/edit` });
  const fields = Object.fromEntries(deal.fields.map((f) => [f.label, f.cell.text]));
  expect(fields).toMatchObject({ Stage: "Met", "At this stage": "since today", "Sent by": "Paul Reyes", "Lead contact": "Raj Mehta", "Last contact": "9 days ago" });
  expect(deal.people?.map((p) => p.name)).toEqual(["Raj Mehta"]);
  expect(deal.links.map((l) => [l.label, l.to.map((t) => t.label)])).toEqual([["Company", ["Okapi"]], ["Sent by", ["Paul Reyes"]]]);
  expect(deal.activity.map((a) => a.title)).toEqual(["Answered: VP Sales", "Asked for: VP Sales", "Moved to Met", "First call", expect.any(String), expect.any(String)]);
  expect(deal.activity.slice(4).map((a) => a.title).sort()).toEqual(["Added to your deal flow", "Paul's intro"]);
  expect(deal.activity[3].lines).toEqual(["Two pilots signed", "Promised: Send feedback"]);

  // The company tells the same story.
  expect((await readRecord(`company:${id}`))!.activity).toEqual(deal.activity);

  const person = (await readRecord(`person:${raj}`))!;
  expect(person).toMatchObject({ title: "Raj Mehta", subtitle: "CEO at Okapi", people: null, sections: [{ title: "Notes", items: ["Prefers a text"] }] });
  expect(person.activity.map((a) => a.title)).toEqual(["First call", "Paul's intro"]);
  expect(person.links.map((l) => l.label)).toEqual(["Works at", "Introduced by"]);
});

it("IN-8: nothing for another owner, a company with no deal, or a made-up name; a site that is not a web address is no link", async () => {
  const id = await startup("Quiet Co");
  expect(await readRecord(`deal:${id}`)).toBeNull();
  expect(await readRecord("person:nobody")).toBeNull();
  expect(await readRecord(`table:${id}`)).toBeNull();
  await getDb().update(companies).set({ domain: "java script:alert(1)" }).where(eq(companies.id, id));
  const site = (await readRecord(`company:${id}`))!.fields.find((f) => f.label === "Website");
  expect(site!.cell.href).toBeUndefined();
  actAs("someone-else");
  expect(await readRecord(`company:${id}`)).toBeNull();
});
