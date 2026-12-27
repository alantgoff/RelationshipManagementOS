import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, people } from "@/db/schema";
import type { Candidacy, OpenAsk } from "@/domain/ask-steps";
import { requireUserId } from "@/server/auth";
import { leadContacts, type PersonName } from "./deal-snapshots";

/**
 * What the decision model reads about asks (spec 0008 section 3), in a few
 * batched queries. Owner-scoped: nothing here takes a user id, and every query
 * names the owner on the ask, the company and the person.
 */

export interface AskSnapshots {
  /** Open asks at a company, by its lead contact. */
  led: Map<string, OpenAsk[]>;
  /** Open asks a person might help with, by that person. */
  candidacies: Map<string, Candidacy[]>;
  /** The portfolio company each person works at, by name. */
  portfolio: Map<string, string>;
}

/**
 * The asks these people carry. Only open asks at companies that are not
 * archived count, and an archived person is nobody's candidate. Who leads is
 * read from everyone at the company, so the answer is the same whichever
 * people are asked about. `call` words a person's name for a sentence.
 */
export async function asksFor(personIds: string[], call: (p: PersonName) => string): Promise<AskSnapshots> {
  const out: AskSnapshots = { led: new Map(), candidacies: new Map(), portfolio: new Map() };
  if (personIds.length === 0) return out;
  const userId = await requireUserId();
  const db = getDb();

  const theirs = await db
    .select({ personId: people.id, companyId: companies.id, company: companies.name, kind: companies.kind })
    .from(people)
    .innerJoin(companies, and(eq(companies.id, people.companyId), eq(companies.userId, userId), isNull(companies.archivedAt)))
    .where(and(eq(people.userId, userId), inArray(people.id, personIds), isNotNull(people.companyId)));
  for (const t of theirs) if (t.kind === "portfolio") out.portfolio.set(t.personId, t.company);

  const asked = new Set(personIds);
  const companyIds = [...new Set(theirs.map((t) => t.companyId))];
  const [open, mine] = await Promise.all([
    companyIds.length
      ? db
          .select({ askId: asks.id, companyId: asks.companyId, title: asks.title, openedAt: asks.openedAt })
          .from(asks)
          .where(and(eq(asks.userId, userId), eq(asks.status, "open"), inArray(asks.companyId, companyIds)))
          .orderBy(asc(asks.openedAt), asc(asks.id))
      : Promise.resolve([]),
    db
      .select({
        candidateId: askCandidates.id,
        personId: askCandidates.personId,
        state: askCandidates.state,
        stateSince: askCandidates.stateSince,
        askId: asks.id,
        title: asks.title,
        companyId: companies.id,
        company: companies.name,
      })
      .from(askCandidates)
      .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId), eq(asks.status, "open")))
      .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId), isNull(companies.archivedAt)))
      .where(and(eq(askCandidates.userId, userId), inArray(askCandidates.personId, personIds)))
      .orderBy(asc(askCandidates.stateSince), asc(askCandidates.id)),
  ]);

  const worksAt = new Map(theirs.map((t) => [t.personId, t.companyId]));
  for (const { personId, ...k } of mine) {
    // They have joined the company that was asking: there is nobody left to introduce them to.
    if (worksAt.get(personId) === k.companyId) continue;
    const list = out.candidacies.get(personId) ?? [];
    list.push(k);
    out.candidacies.set(personId, list);
  }
  if (open.length === 0) return out;

  const openIds = open.map((a) => a.askId);
  const [leads, suggested] = await Promise.all([
    leadContacts([...new Set(open.map((a) => a.companyId))]),
    db
      .select({ askId: askCandidates.askId, state: askCandidates.state, stateSince: askCandidates.stateSince, id: people.id, fullName: people.fullName, preferredName: people.preferredName })
      .from(askCandidates)
      .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId), isNull(people.archivedAt)))
      .where(and(eq(askCandidates.userId, userId), inArray(askCandidates.askId, openIds))),
  ]);
  const nameOfCompany = new Map(theirs.map((t) => [t.companyId, t.company]));
  for (const a of open) {
    const lead = leads.get(a.companyId);
    if (!lead || !asked.has(lead.id)) continue;
    const on = suggested.filter((s) => s.askId === a.askId);
    const list = out.led.get(lead.id) ?? [];
    list.push({
      askId: a.askId,
      companyId: a.companyId,
      company: nameOfCompany.get(a.companyId)!,
      title: a.title,
      openedAt: a.openedAt,
      live: on.filter((s) => s.state !== "no_fit").length,
      declined: on.filter((s) => s.state === "no_fit").length,
      introduced: on.filter((s) => s.state === "introduced").map((s) => ({ name: call(s), at: s.stateSince })),
    });
    out.led.set(lead.id, list);
  }
  return out;
}
