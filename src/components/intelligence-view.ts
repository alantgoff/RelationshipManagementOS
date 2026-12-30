import { BOARD_STAGES, dealNeed, ownerDay, roundAndSector, stageAge, usd } from "@/components/deal-display";
import { shortDay } from "@/domain/calendar-days";
import {
  COMPANY_KINDS,
  COMPANY_KIND_LABELS,
  DEAL_SOURCE_QUALITIES,
  DEAL_STAGE_LABELS,
  HEALTH_LABELS,
  LP_STAGES,
  LP_STAGE_LABELS,
  ROLE_LABELS,
  ROLE_ORDER,
  ROUNDS,
  ROUND_LABELS,
  type Health,
} from "@/domain/enums";
import { buildNetwork, type Network } from "@/domain/network";
import { plural } from "@/domain/phrases";
import type { FeatureFlags } from "@/domain/progression";
import type { Cell, Column, Row, Sort, Table } from "@/domain/table-view";
import { daysAgo } from "@/lib/format";
import { localDate } from "@/lib/time";
import type { IntelligenceData } from "@/server/queries/intelligence";
import type { PersonRow } from "@/server/queries/people";

/** What the Intelligence page shows, worded (spec 0009). Plain functions, run on the server. */

/** Warmest first. */
const HEALTH_ORDER: readonly Health[] = ["fresh", "warm", "due", "cold", "never", "no_cadence"];
const QUALITY_LABELS = { unknown: "Unknown", low: "Low", medium: "Medium", high: "High" } as const;

const text = (v: string | null | undefined): Cell | undefined => (v?.trim() ? { text: v.trim() } : undefined);
/** A number said by `say`, and sorted as the number it is. */
const amount = (n: number | null, say: (n: number) => string): Cell | undefined => (n == null ? undefined : { text: say(n), sort: n });
/** Several values in one cell, each its own filter choice. */
const several = (values: string[]): Cell | undefined => (values.length > 0 ? { text: values.join(", "), values } : undefined);
/** One of a fixed set, sorted by its place in `order`. */
const ranked = <T extends string>(v: T | null, order: readonly T[], labels: Record<T, string>): Cell | undefined =>
  v ? { text: labels[v], sort: order.indexOf(v) } : undefined;
const health = (h: Health): Cell => ({ text: HEALTH_LABELS[h], sort: HEALTH_ORDER.indexOf(h), health: h });
const company = (name: string, id: string): Cell => ({ text: name, href: `/companies/${id}` });
const person = (p: { id: string; name: string } | null): Cell | undefined => (p ? { text: p.name, href: `/people/${p.id}` } : undefined);
/** The owner's calendar day. */
const day = (d: Date, timeZone: string): Cell => ({ text: ownerDay(d, timeZone), sort: d.getTime() });
const ago = (d: Date | null, timeZone: string, now: Date): Cell | undefined => (d ? { text: daysAgo(d, timeZone, now), sort: d.getTime() } : undefined);

/** A column, and what it says of one record: nothing when that is not known. */
type Filled<T> = [column: Column, cell: (record: T) => Cell | undefined];

function tableOf<T>(records: T[], id: (record: T) => string, sort: Sort, columns: Filled<T>[]): Table {
  const rows = records.map((r) => {
    const cells: Row["cells"] = {};
    for (const [{ key }, cellOf] of columns) {
      const cell = cellOf(r);
      if (cell) cells[key] = cell;
    }
    return { id: id(r), cells };
  });
  return { columns: columns.map(([column]) => column), rows, sort };
}

export function peopleTable({ people, timeZone }: IntelligenceData, features: FeatureFlags, now: Date): Table {
  const lpStage: Filled<PersonRow> = [{ key: "lpStage", label: "LP stage", filter: true }, (p) => ranked(p.lpStage, LP_STAGES, LP_STAGE_LABELS)];
  const dealSource: Filled<PersonRow> = [
    { key: "dealSource", label: "Deal source", filter: true },
    (p) => ranked(p.dealSourceQuality, DEAL_SOURCE_QUALITIES, QUALITY_LABELS),
  ];
  return tableOf(people, (p) => p.id, { key: "updated", desc: true }, [
    [{ key: "name", label: "Name", shown: true }, (p) => ({ text: p.fullName, href: `/people/${p.id}` })],
    [{ key: "company", label: "Company", shown: true }, (p) => (p.company && p.companyId ? company(p.company, p.companyId) : text(p.company))],
    [{ key: "health", label: "Relationship health", shown: true, filter: true }, (p) => health(p.health)],
    [{ key: "lastContact", label: "Last contact", shown: true }, (p) => ago(p.lastInteractionAt, timeZone, now)],
    [{ key: "updated", label: "Updated", shown: true }, (p) => day(p.updatedAt, timeZone)],
    [{ key: "roles", label: "Roles", filter: true }, (p) => several(ROLE_ORDER.filter((r) => p.roles.includes(r)).map((r) => ROLE_LABELS[r]))],
    [{ key: "title", label: "Title" }, (p) => text(p.title)],
    [{ key: "location", label: "Location" }, (p) => text(p.location)],
    [{ key: "labels", label: "Labels", filter: true }, (p) => several(p.tags)],
    [{ key: "email", label: "Email" }, (p) => text(p.email)],
    [{ key: "cadence", label: "Schedule" }, (p) => amount(p.cadenceDays || null, (n) => `Every ${plural(n, "day")}`)],
    ...(features.lpPipeline ? [lpStage] : []),
    ...(features.dealSources ? [dealSource] : []),
    [{ key: "added", label: "Added" }, (p) => day(p.createdAt, timeZone)],
  ]);
}

export function companiesTable({ companies, people, timeZone }: IntelligenceData, now: Date): Table {
  const known = new Map<string, number>();
  for (const p of people) if (p.companyId) known.set(p.companyId, (known.get(p.companyId) ?? 0) + 1);
  return tableOf(companies, (c) => c.id, { key: "updated", desc: true }, [
    [{ key: "name", label: "Name", shown: true }, (c) => company(c.name, c.id)],
    [{ key: "kind", label: "Kind", shown: true, filter: true }, (c) => ranked(c.kind, COMPANY_KINDS, COMPANY_KIND_LABELS)],
    [{ key: "stage", label: "Deal stage", shown: true, filter: true }, (c) => ranked(c.dealStage, BOARD_STAGES, DEAL_STAGE_LABELS)],
    [{ key: "people", label: "People", shown: true }, (c) => amount(known.get(c.id) ?? 0, String)],
    [{ key: "lastContact", label: "Last contact", shown: true }, (c) => ago(c.lastContactAt, timeZone, now)],
    [{ key: "updated", label: "Updated", shown: true }, (c) => day(c.updatedAt, timeZone)],
    [{ key: "round", label: "Round", filter: true }, (c) => ranked(c.round, ROUNDS, ROUND_LABELS)],
    [{ key: "sector", label: "Sector", filter: true }, (c) => text(c.sector)],
    [{ key: "location", label: "Location" }, (c) => text(c.location)],
    [{ key: "website", label: "Website" }, (c) => text(c.domain)],
    [{ key: "added", label: "Added" }, (c) => day(c.createdAt, timeZone)],
  ]);
}

export function dealsTable({ deals }: IntelligenceData): Table {
  return tableOf(deals, (d) => d.companyId, { key: "stage", desc: false }, [
    [{ key: "name", label: "Company", shown: true }, (d) => company(d.company, d.companyId)],
    [{ key: "stage", label: "Stage", shown: true, filter: true }, (d) => ranked(d.stage, BOARD_STAGES, DEAL_STAGE_LABELS)],
    [{ key: "clock", label: "At this stage", shown: true }, (d) => amount(d.daysAtStage, (n) => stageAge(d.stage, n))],
    [{ key: "lead", label: "Lead contact", shown: true }, (d) => person(d.lead)],
    [{ key: "source", label: "Sent by", shown: true }, (d) => person(d.source)],
    [{ key: "raising", label: "Raising", shown: true }, (d) => amount(d.raisingUsd, usd)],
    [{ key: "round", label: "Round", filter: true }, (d) => ranked(d.round, ROUNDS, ROUND_LABELS)],
    [{ key: "sector", label: "Sector", filter: true }, (d) => text(d.sector)],
    [{ key: "next", label: "Next step" }, (d) => text(dealNeed(d.step)?.title)],
    [{ key: "checkBack", label: "Check back" }, (d) => (d.revisitOn ? { text: shortDay(d.revisitOn), sort: Date.parse(d.revisitOn) } : undefined)],
    [{ key: "asks", label: "Open asks" }, (d) => amount(d.openAsks || null, String)],
    [{ key: "reason", label: "Why it ended" }, (d) => text(d.passReason)],
  ]);
}

const list = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

/** The network, and today as the day number its days are counted in. */
export function networkOf(data: IntelligenceData, now: Date): { network: Network; today: number } {
  const dayOf = (d: Date) => Date.parse(`${localDate(d, data.timeZone)}T00:00:00Z`) / 86_400_000;
  const today = dayOf(now);
  const deals = new Map(data.deals.map((d) => [d.companyId, d]));
  const network = buildNetwork({
    today,
    people: data.people.map((p) => {
      const first = data.firstSpoke.get(p.id);
      const job = p.title && p.company ? `${p.title} at ${p.company}` : (p.title ?? p.company);
      return {
        id: p.id,
        name: p.fullName,
        detail: list(job, HEALTH_LABELS[p.health], p.lastInteractionAt && `last contact ${daysAgo(p.lastInteractionAt, data.timeZone, now)}`),
        companyId: p.companyId,
        day: Math.min(dayOf(p.createdAt), first ? dayOf(first) : Infinity),
      };
    }),
    companies: data.companies.map((c) => {
      const d = deals.get(c.id);
      return {
        id: c.id,
        name: c.name,
        detail: list(COMPANY_KIND_LABELS[c.kind], roundAndSector(c), c.location),
        day: dayOf(c.createdAt),
        deal: d
          ? {
              detail: list(d.daysAtStage == null ? DEAL_STAGE_LABELS[d.stage] : `${DEAL_STAGE_LABELS[d.stage]} ${stageAge(d.stage, d.daysAtStage)}`, d.raisingUsd != null && `raising ${usd(d.raisingUsd)}`),
              isNew: d.stage === "new",
              sinceDay: d.stageSince ? dayOf(d.stageSince) : null,
              sourcePersonId: d.source?.id ?? null,
            }
          : null,
      };
    }),
    intros: data.intros.map((i) => ({ ...i, day: dayOf(i.at) })),
    helpers: data.helpers.map((h) => ({ ...h, day: dayOf(h.at) })),
  });
  return { network, today };
}
