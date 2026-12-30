import { and, asc, eq, inArray, isNotNull, isNull, min } from "drizzle-orm";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, interactions, people, type Company } from "@/db/schema";
import type { FeatureFlags } from "@/domain/progression";
import { safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { dealsBoard, type DealRow } from "./companies";
import { companyContact } from "./deal-snapshots";
import { listPeople, type PersonRow } from "./people";
import { getSettings } from "./settings";

/**
 * Everything the Intelligence page shows (spec 0009): the owner's live people,
 * companies and deals, and what links them. Owner-scoped through
 * requireUserId(), as every read here is.
 */
export interface IntelligenceData {
  timeZone: string;
  people: PersonRow[];
  companies: (Company & { lastContactAt: Date | null })[];
  deals: DealRow[];
  /** Each person's first conversation. */
  firstSpoke: Map<string, Date>;
  intros: { personId: string; introducedId: string; byOwner: boolean; at: Date }[];
  /** People the owner introduced to a company that had asked for something. */
  helpers: { personId: string; companyId: string; at: Date }[];
}

export type IntelligenceView = "graph" | "people" | "companies" | "deals";

/** The graph needs all of it; a table only its own part, and what it does not show is left empty. */
export async function intelligenceData(features: FeatureFlags, now = new Date(), view: IntelligenceView = "graph"): Promise<IntelligenceData> {
  const userId = await requireUserId();
  const db = getDb();
  const graph = view === "graph";
  const when = <T>(shown: boolean, read: () => PromiseLike<T[]>): PromiseLike<T[]> => (shown ? read() : Promise.resolve([]));
  const [settings, everyone, firms, deals, first, intros, helpers] = await Promise.all([
    getSettings(),
    when(view !== "deals", () => listPeople({}, now)),
    when(graph || view === "companies", () =>
      db.select().from(companies).where(and(eq(companies.userId, userId), isNull(companies.archivedAt))).orderBy(asc(companies.name), asc(companies.id)),
    ),
    // The graph does not show next steps, so none are worked out for it.
    when(graph || view === "deals", () => dealsBoard(graph ? null : features, now)),
    when(graph, () => db.select({ personId: interactions.personId, at: min(interactions.occurredAt) }).from(interactions).where(eq(interactions.userId, userId)).groupBy(interactions.personId)),
    when(graph, () =>
      db
        .select({ personId: interactions.personId, introducedId: interactions.introducedPersonId, byOwner: interactions.byOwner, at: interactions.occurredAt })
        .from(interactions)
        .where(and(eq(interactions.userId, userId), isNotNull(interactions.introducedPersonId)))
        .orderBy(asc(interactions.occurredAt), asc(interactions.id)),
    ),
    when(graph, () =>
      db
        .select({ personId: askCandidates.personId, companyId: asks.companyId, introducedAt: askCandidates.introducedAt, stateSince: askCandidates.stateSince })
        .from(askCandidates)
        .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
        .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId)))
        .where(and(eq(askCandidates.userId, userId), inArray(askCandidates.state, ["introduced", "helped"])))
        .orderBy(asc(askCandidates.stateSince), asc(askCandidates.id)),
    ),
  ]);
  const contact = await companyContact(firms.map((c) => c.id));
  return {
    timeZone: safeTimeZone(settings.timezone),
    people: everyone,
    companies: firms.map((c) => ({ ...c, lastContactAt: contact.get(c.id)?.lastContactAt ?? null })),
    deals,
    firstSpoke: new Map(first.flatMap((f) => (f.at ? [[f.personId, f.at] as const] : []))),
    intros: intros.map((i) => ({ ...i, introducedId: i.introducedId! })),
    helpers: helpers.map((h) => ({ personId: h.personId, companyId: h.companyId, at: h.introducedAt ?? h.stateSince })),
  };
}
