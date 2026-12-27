import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, interactions, people } from "@/db/schema";
import { calendarDaysBetween, quarterLabel, quarterOf } from "@/domain/calendar-days";
import type { AskKind, AskStatus, CandidateState, CompanyKind, Health, Round } from "@/domain/enums";
import { suggestCandidates, type PersonToMatch } from "@/domain/matching";
import { safeTimeZone } from "@/lib/time";
import { requireUserId } from "@/server/auth";
import { uuid } from "@/server/validation";
import { leadContacts } from "./deal-snapshots";
import { listPeople } from "./people";
import { getSettings } from "./settings";

/**
 * What the pages and the assistant read about asks (spec 0008 section 4).
 * Owner-scoped through requireUserId(): no read takes a user id, and every
 * query names the owner on the ask, the company and the person.
 */

export interface AskCandidate {
  id: string;
  personId: string;
  name: string;
  /** Archived since they were put forward. They stay on the record, and no step asks about them. */
  archived: boolean;
  state: CandidateState;
  /** Calendar days in the owner's timezone since they reached this state. */
  daysAtState: number;
  /** An intro was made for them, whatever came of it. */
  introduced: boolean;
  note: string | null;
}

export interface AskView {
  id: string;
  companyId: string;
  kind: AskKind;
  title: string;
  detail: string | null;
  status: AskStatus;
  /** Calendar days in the owner's timezone since it was taken on. */
  daysOpen: number;
  closedAt: Date | null;
  /** Those who helped first, then by how far the intro has come; no fit last. */
  candidates: AskCandidate[];
}

export interface Helper {
  personId: string;
  name: string;
  reason: string;
}

export interface OpenAskView extends AskView {
  /** People who might help and are not on it yet, best first. */
  helpers: Helper[];
}

/** How a company's asks list who is on them. */
const STATE_ORDER: Record<CandidateState, number> = { helped: 0, introduced: 1, asked: 2, idea: 3, no_fit: 4 };

/** What "days ago" is counted in, for every read here. */
async function ownerClock(now: Date): Promise<{ timeZone: string; daysSince: (at: Date) => number }> {
  const timeZone = safeTimeZone((await getSettings()).timezone);
  // Never negative: something dated ahead reads as today.
  return { timeZone, daysSince: (at) => Math.max(0, calendarDaysBetween(at, now, timeZone)) };
}

/** The asks of these companies, each with who is on it: open ones longest-waiting first, then closed ones, latest first. */
async function asksOf(companyIds: string[], daysSince: (at: Date) => number, status?: "open"): Promise<AskView[]> {
  if (companyIds.length === 0) return [];
  const userId = await requireUserId();
  const db = getDb();
  const rows = await db
    .select()
    .from(asks)
    .where(and(eq(asks.userId, userId), inArray(asks.companyId, companyIds), status ? eq(asks.status, status) : undefined))
    .orderBy(sql`(${asks.status} = 'open') desc`, sql`${asks.closedAt} desc nulls first`, asc(asks.openedAt), asc(asks.id));
  if (rows.length === 0) return [];
  const on = await db
    .select({
      askId: askCandidates.askId,
      id: askCandidates.id,
      personId: people.id,
      name: people.fullName,
      archivedAt: people.archivedAt,
      state: askCandidates.state,
      stateSince: askCandidates.stateSince,
      introducedAt: askCandidates.introducedAt,
      note: askCandidates.note,
    })
    .from(askCandidates)
    .innerJoin(people, and(eq(people.id, askCandidates.personId), eq(people.userId, userId)))
    .where(and(eq(askCandidates.userId, userId), inArray(askCandidates.askId, rows.map((r) => r.id))))
    .orderBy(asc(askCandidates.stateSince), asc(people.fullName), asc(askCandidates.id));
  return rows.map((a) => ({
    id: a.id,
    companyId: a.companyId,
    kind: a.kind,
    title: a.title,
    detail: a.detail,
    status: a.status,
    daysOpen: daysSince(a.openedAt),
    closedAt: a.closedAt,
    candidates: on
      .filter((c) => c.askId === a.id)
      .map((c) => ({ id: c.id, personId: c.personId, name: c.name, archived: c.archivedAt != null, state: c.state, daysAtState: daysSince(c.stateSince), introduced: c.introducedAt != null, note: c.note }))
      .sort((x, y) => STATE_ORDER[x.state] - STATE_ORDER[y.state]),
  }));
}

/** The owner's people as matching reads them, with their names. */
async function network(now: Date): Promise<{ toMatch: PersonToMatch[]; names: Map<string, string> }> {
  const userId = await requireUserId();
  const [rows, firms] = await Promise.all([
    listPeople({}, now),
    getDb().select({ id: companies.id, kind: companies.kind, sector: companies.sector }).from(companies).where(eq(companies.userId, userId)),
  ]);
  const firm = new Map(firms.map((c) => [c.id, c]));
  return {
    names: new Map(rows.map((p) => [p.id, p.fullName])),
    toMatch: rows.map((p) => {
      const at = p.companyId ? firm.get(p.companyId) : undefined;
      return {
        id: p.id,
        roles: p.roles,
        title: p.title,
        tags: p.tags,
        companyId: p.companyId,
        company: p.company,
        companyKind: at?.kind ?? null,
        companySector: at?.sector ?? null,
        notes: p.notes,
        howWeMet: p.howWeMet,
        health: p.health,
        lastContactAt: p.lastInteractionAt,
        archived: false,
      };
    }),
  };
}

/** One company's asks: the open ones with people who might help, and the closed ones as the record. */
export async function companyAsks(companyId: string, now = new Date()): Promise<{ open: OpenAskView[]; closed: AskView[] }> {
  const userId = await requireUserId();
  if (!uuid.safeParse(companyId).success) return { open: [], closed: [] };
  const [[company], { daysSince }] = await Promise.all([
    getDb().select({ id: companies.id, sector: companies.sector }).from(companies).where(and(eq(companies.id, companyId), eq(companies.userId, userId))),
    ownerClock(now),
  ]);
  if (!company) return { open: [], closed: [] };
  const all = await asksOf([companyId], daysSince);
  const open = all.filter((a) => a.status === "open");
  // The whole network is read only when there is something to match it with.
  const net = open.length ? await network(now) : null;
  return {
    open: open.map((a) => ({
      ...a,
      helpers: suggestCandidates(a, company, net!.toMatch, new Set(a.candidates.map((c) => c.personId))).map((s) => ({ personId: s.personId, name: net!.names.get(s.personId)!, reason: s.reason })),
    })),
    closed: all.filter((a) => a.status !== "open"),
  };
}

/** How many asks are open at each of these companies; one with none has no entry. */
export async function openAskCounts(companyIds: string[]): Promise<Map<string, number>> {
  if (companyIds.length === 0) return new Map();
  const userId = await requireUserId();
  const rows = await getDb()
    .select({ companyId: asks.companyId, n: count() })
    .from(asks)
    .where(and(eq(asks.userId, userId), eq(asks.status, "open"), inArray(asks.companyId, companyIds)))
    .groupBy(asks.companyId);
  return new Map(rows.map((r) => [r.companyId, Number(r.n)]));
}

export interface HelpingWith {
  candidateId: string;
  askId: string;
  title: string;
  companyId: string;
  company: string;
  status: AskStatus;
  state: CandidateState;
  daysAtState: number;
}

/** The asks a person is on: open ones first, then the closed ones, latest move first in each. */
export async function helpingWith(personId: string, now = new Date()): Promise<HelpingWith[]> {
  const userId = await requireUserId();
  if (!uuid.safeParse(personId).success) return [];
  const [rows, { daysSince }] = await Promise.all([
    getDb()
      .select({
        candidateId: askCandidates.id,
        askId: asks.id,
        title: asks.title,
        companyId: companies.id,
        company: companies.name,
        status: asks.status,
        state: askCandidates.state,
        stateSince: askCandidates.stateSince,
      })
      .from(askCandidates)
      .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
      .innerJoin(companies, and(eq(companies.id, asks.companyId), eq(companies.userId, userId)))
      .where(and(eq(askCandidates.userId, userId), eq(askCandidates.personId, personId)))
      .orderBy(sql`(${asks.status} = 'open') desc`, desc(askCandidates.stateSince), asc(askCandidates.id)),
    ownerClock(now),
  ]);
  return rows.map(({ stateSince, ...r }) => ({ ...r, daysAtState: daysSince(stateSince) }));
}

/** What the owner did for companies in one quarter (spec 0008 section 4). */
export interface HelpGiven {
  /** "Q4 2026", in the owner's timezone. */
  quarter: string;
  /** Intros made: people put forward who reached introduced, by the day the intro was made. One person met one company once, however many of its asks they are on. */
  intros: number;
  /** Asks closed as done. */
  answered: number;
  /** People marked as having helped, once each. */
  helped: number;
}

/** This quarter and the one before, on the owner's calendar. Every company counts, whatever has become of it since. */
export async function helpGiven(now = new Date()): Promise<{ current: HelpGiven; previous: HelpGiven }> {
  const userId = await requireUserId();
  const { timeZone } = await ownerClock(now);
  const db = getDb();
  // Two quarters are never longer than this; the exact cut is made on the owner's calendar below.
  const since = new Date(now.getTime() - 190 * 86_400_000);
  const [met, on, closed] = await Promise.all([
    db
      .select({ at: sql<Date>`min(${askCandidates.introducedAt})`.mapWith((v) => new Date(v)) })
      .from(askCandidates)
      .innerJoin(asks, and(eq(asks.id, askCandidates.askId), eq(asks.userId, userId)))
      .where(and(eq(askCandidates.userId, userId), isNotNull(askCandidates.introducedAt)))
      .groupBy(askCandidates.personId, asks.companyId),
    db
      .select({ personId: askCandidates.personId, state: askCandidates.state, stateSince: askCandidates.stateSince })
      .from(askCandidates)
      .where(and(eq(askCandidates.userId, userId), eq(askCandidates.state, "helped"), gte(askCandidates.stateSince, since))),
    db.select({ closedAt: asks.closedAt }).from(asks).where(and(eq(asks.userId, userId), eq(asks.status, "done"), gte(asks.closedAt, since))),
  ]);
  const thisQuarter = quarterOf(now, timeZone);
  const inQuarter = (quarter: number): HelpGiven => {
    const during = (at: Date | null) => at != null && quarterOf(at, timeZone) === quarter;
    return {
      quarter: quarterLabel(quarter),
      intros: met.filter((m) => during(m.at)).length,
      answered: closed.filter((a) => during(a.closedAt)).length,
      helped: new Set(on.filter((c) => during(c.stateSince)).map((c) => c.personId)).size,
    };
  };
  return { current: inQuarter(thisQuarter), previous: inQuarter(thisQuarter - 1) };
}

/** Someone the owner speaks to at a portfolio company. */
export interface PortfolioContact {
  id: string;
  name: string;
  founder: boolean;
  health: Health;
  /** Calendar days since a conversation with them; null when none is logged. A note is not a conversation. */
  daysQuiet: number | null;
}

export interface PortfolioCompany {
  id: string;
  name: string;
  kind: CompanyKind;
  round: Round | null;
  sector: string | null;
  /** Its founders by name; with none on file, its lead contact. */
  contacts: PortfolioContact[];
  asks: AskView[];
}

/** A founder this long without a conversation is named at the top of the Portfolio page. */
export const QUIET_FOUNDER_DAYS = 45;

export interface PortfolioBoard {
  companies: PortfolioCompany[];
  /** Portfolio founders not spoken to in 45 days, longest first; those never spoken to lead. */
  quiet: (PortfolioContact & { companyId: string; company: string })[];
  help: { current: HelpGiven; previous: HelpGiven };
}

/** Every portfolio company that is not archived, by name (spec 0008 section 4). */
export async function portfolioBoard(now = new Date()): Promise<PortfolioBoard> {
  const userId = await requireUserId();
  const db = getDb();
  const [held, { daysSince }, help] = await Promise.all([
    db
      .select({ id: companies.id, name: companies.name, kind: companies.kind, round: companies.round, sector: companies.sector })
      .from(companies)
      .where(and(eq(companies.userId, userId), eq(companies.kind, "portfolio"), isNull(companies.archivedAt))),
    ownerClock(now),
    helpGiven(now),
  ]);
  const ids = held.map((c) => c.id);
  const [open, members, leads, spoken] = await Promise.all([
    asksOf(ids, daysSince, "open"),
    listPeople({ companyIds: ids }, now),
    leadContacts(ids),
    ids.length
      ? db
          .select({ personId: interactions.personId, at: sql<Date>`max(${interactions.occurredAt})`.mapWith((v) => new Date(v)) })
          .from(interactions)
          .innerJoin(people, and(eq(people.id, interactions.personId), eq(people.userId, userId), isNotNull(people.companyId), inArray(people.companyId, ids)))
          .where(and(eq(interactions.userId, userId), ne(interactions.type, "note")))
          .groupBy(interactions.personId)
      : Promise.resolve([]),
  ]);
  const lastSpoke = new Map(spoken.map((s) => [s.personId, s.at]));

  const rows = held
    .map((c): PortfolioCompany => {
      const contact = (p: (typeof members)[number]): PortfolioContact => {
        const at = lastSpoke.get(p.id);
        return { id: p.id, name: p.fullName, founder: p.roles.includes("founder"), health: p.health, daysQuiet: at ? daysSince(at) : null };
      };
      const here = members.filter((p) => p.companyId === c.id);
      const founders = here.filter((p) => p.roles.includes("founder"));
      const lead = here.filter((p) => p.id === leads.get(c.id)?.id);
      return { ...c, contacts: (founders.length ? founders : lead).map(contact), asks: open.filter((a) => a.companyId === c.id) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    quiet: rows
      .flatMap((c) => c.contacts.filter((p) => p.founder && (p.daysQuiet == null || p.daysQuiet >= QUIET_FOUNDER_DAYS)).map((p) => ({ ...p, companyId: c.id, company: c.name })))
      .sort((a, b) => (b.daysQuiet ?? Infinity) - (a.daysQuiet ?? Infinity) || a.name.localeCompare(b.name)),
    companies: rows,
    help,
  };
}
