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
  type Round,
} from "@/domain/enums";
import { buildNetwork, type Network } from "@/domain/network";
import { plural } from "@/domain/phrases";
import type { FeatureFlags } from "@/domain/progression";
import type { Cell, Column, Row, Table } from "@/domain/table-view";
import { daysAgo } from "@/lib/format";
import { localDate } from "@/lib/time";
import type { IntelligenceData } from "@/server/queries/intelligence";

/** What the Intelligence page shows, worded (spec 0009). Plain functions, run on the server. */

/** Warmest first. */
const HEALTH_ORDER: readonly Health[] = ["fresh", "warm", "due", "cold", "never", "no_cadence"];
const QUALITY_LABELS = { unknown: "Unknown", low: "Low", medium: "Medium", high: "High" } as const;

const text = (v: string | null | undefined): Cell | undefined => (v?.trim() ? { text: v.trim() } : undefined);
const company = (name: string, id: string): Cell => ({ text: name, href: `/companies/${id}` });
const person = (p: { id: string; name: string } | null): Cell | undefined => (p ? { text: p.name, href: `/people/${p.id}` } : undefined);
const roundCell = (r: Round | null): Cell | undefined => (r ? { text: ROUND_LABELS[r], sort: ROUNDS.indexOf(r) } : undefined);

/** A row holding only the cells that are known. */
function row(id: string, cells: Record<string, Cell | undefined>): Row {
  return { id, cells: Object.fromEntries(Object.entries(cells).filter((e): e is [string, Cell] => e[1] !== undefined)) };
}

function clock(timeZone: string, now: Date) {
  return {
    /** The owner's calendar day. */
    day: (d: Date): Cell => ({ text: ownerDay(d, timeZone), sort: d.getTime() }),
    ago: (d: Date | null): Cell | undefined => (d ? { text: daysAgo(d, timeZone, now), sort: d.getTime() } : undefined),
  };
}

export function peopleTable({ people, timeZone }: IntelligenceData, features: FeatureFlags, now: Date): Table {
  const { day, ago } = clock(timeZone, now);
  const columns: Column[] = [
    { key: "name", label: "Name", shown: true },
    { key: "company", label: "Company", shown: true },
    { key: "health", label: "Relationship health", shown: true, filter: true },
    { key: "lastContact", label: "Last contact", shown: true },
    { key: "updated", label: "Updated", shown: true },
    { key: "roles", label: "Roles", filter: true },
    { key: "title", label: "Title" },
    { key: "location", label: "Location" },
    { key: "labels", label: "Labels", filter: true },
    { key: "email", label: "Email" },
    { key: "cadence", label: "Schedule" },
    ...(features.lpPipeline ? [{ key: "lpStage", label: "LP stage", filter: true }] : []),
    ...(features.dealSources ? [{ key: "dealSource", label: "Deal source", filter: true }] : []),
    { key: "added", label: "Added" },
  ];
  const rows = people.map((p) => {
    const roles = ROLE_ORDER.filter((r) => p.roles.includes(r));
    return row(p.id, {
      name: { text: p.fullName, href: `/people/${p.id}` },
      company: p.company ? (p.companyId ? company(p.company, p.companyId) : text(p.company)) : undefined,
      health: { text: HEALTH_LABELS[p.health], sort: HEALTH_ORDER.indexOf(p.health), health: p.health },
      lastContact: ago(p.lastInteractionAt),
      updated: day(p.updatedAt),
      roles: roles.length > 0 ? { text: roles.map((r) => ROLE_LABELS[r]).join(", "), values: roles.map((r) => ROLE_LABELS[r]) } : undefined,
      title: text(p.title),
      location: text(p.location),
      labels: p.tags.length > 0 ? { text: p.tags.join(", "), values: p.tags } : undefined,
      email: text(p.email),
      cadence: p.cadenceDays ? { text: `Every ${plural(p.cadenceDays, "day")}`, sort: p.cadenceDays } : undefined,
      lpStage: features.lpPipeline && p.lpStage ? { text: LP_STAGE_LABELS[p.lpStage], sort: LP_STAGES.indexOf(p.lpStage) } : undefined,
      dealSource: features.dealSources && p.dealSourceQuality ? { text: QUALITY_LABELS[p.dealSourceQuality], sort: DEAL_SOURCE_QUALITIES.indexOf(p.dealSourceQuality) } : undefined,
      added: day(p.createdAt),
    });
  });
  return { columns, rows, sort: { key: "updated", desc: true } };
}

export function companiesTable({ companies, people, timeZone }: IntelligenceData, now: Date): Table {
  const { day, ago } = clock(timeZone, now);
  const known = new Map<string, number>();
  for (const p of people) if (p.companyId) known.set(p.companyId, (known.get(p.companyId) ?? 0) + 1);
  const columns: Column[] = [
    { key: "name", label: "Name", shown: true },
    { key: "kind", label: "Kind", shown: true, filter: true },
    { key: "stage", label: "Deal stage", shown: true, filter: true },
    { key: "people", label: "People", shown: true },
    { key: "lastContact", label: "Last contact", shown: true },
    { key: "updated", label: "Updated", shown: true },
    { key: "round", label: "Round", filter: true },
    { key: "sector", label: "Sector", filter: true },
    { key: "location", label: "Location" },
    { key: "website", label: "Website" },
    { key: "added", label: "Added" },
  ];
  const rows = companies.map((c) => {
    const n = known.get(c.id) ?? 0;
    return row(c.id, {
      name: company(c.name, c.id),
      kind: { text: COMPANY_KIND_LABELS[c.kind], sort: COMPANY_KINDS.indexOf(c.kind) },
      stage: c.dealStage ? { text: DEAL_STAGE_LABELS[c.dealStage], sort: BOARD_STAGES.indexOf(c.dealStage) } : undefined,
      people: { text: String(n), sort: n },
      lastContact: ago(c.lastContactAt),
      updated: day(c.updatedAt),
      round: roundCell(c.round),
      sector: text(c.sector),
      location: text(c.location),
      website: text(c.domain),
      added: day(c.createdAt),
    });
  });
  return { columns, rows, sort: { key: "updated", desc: true } };
}

export function dealsTable({ deals }: IntelligenceData): Table {
  const columns: Column[] = [
    { key: "name", label: "Company", shown: true },
    { key: "stage", label: "Stage", shown: true, filter: true },
    { key: "clock", label: "At this stage", shown: true },
    { key: "lead", label: "Lead contact", shown: true },
    { key: "source", label: "Sent by", shown: true },
    { key: "raising", label: "Raising", shown: true },
    { key: "round", label: "Round", filter: true },
    { key: "sector", label: "Sector", filter: true },
    { key: "next", label: "Next step" },
    { key: "checkBack", label: "Check back" },
    { key: "asks", label: "Open asks" },
    { key: "reason", label: "Why it ended" },
  ];
  const rows = deals.map((d) =>
    row(d.companyId, {
      name: company(d.company, d.companyId),
      stage: { text: DEAL_STAGE_LABELS[d.stage], sort: BOARD_STAGES.indexOf(d.stage) },
      clock: d.daysAtStage == null ? undefined : { text: stageAge(d.stage, d.daysAtStage), sort: d.daysAtStage },
      lead: person(d.lead),
      source: person(d.source),
      raising: d.raisingUsd == null ? undefined : { text: usd(d.raisingUsd), sort: d.raisingUsd },
      round: roundCell(d.round),
      sector: text(d.sector),
      next: text(dealNeed(d.step)?.title),
      checkBack: d.revisitOn ? { text: shortDay(d.revisitOn), sort: Date.parse(d.revisitOn) } : undefined,
      asks: d.openAsks > 0 ? { text: String(d.openAsks), sort: d.openAsks } : undefined,
      reason: text(d.passReason),
    }),
  );
  return { columns, rows, sort: { key: "stage", desc: false } };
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
