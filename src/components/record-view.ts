import { daysSince, dealNeed, lastSpoke, ownerDay, roundAndSector, stageAge, usd } from "@/components/deal-display";
import { shortDay } from "@/domain/calendar-days";
import { COMPANY_KIND_LABELS, DEAL_STAGE_LABELS, HEALTH_LABELS, INTERACTION_TYPE_LABELS, LP_STAGE_LABELS, ROLE_LABELS, ROLE_ORDER, ROUND_LABELS, type DealStage } from "@/domain/enums";
import { companyNode, dealNode, linksOf, personNode, type Network } from "@/domain/network";
import type { NextStep } from "@/domain/next-steps";
import { plural } from "@/domain/phrases";
import type { Activity, RecordView } from "@/domain/record";
import type { Cell } from "@/domain/table-view";
import { daysAgo } from "@/lib/format";
import type { PersonDetail } from "@/server/queries/person";
import type { CompanyHistory, Talk } from "@/server/queries/record";

/** A record's panel, worded (spec 0009 section 3). Plain functions, run on the server. */

export interface Clock {
  now: Date;
  timeZone: string;
}

type Fields = RecordView["fields"];
const field = (label: string, value: string | Cell | null | undefined): Fields => {
  const cell = typeof value === "string" ? { text: value.trim() } : value;
  return cell?.text ? [{ label, cell }] : [];
};
const section = (title: string, ...items: (string | null | undefined)[]): RecordView["sections"] => {
  const said = items.flatMap((i) => (i?.trim() ? [i.trim()] : []));
  return said.length > 0 ? [{ title, items: said }] : [];
};
const person = (p: { id: string; name: string } | null): Cell | null => (p ? { text: p.name, href: `/people/${p.id}` } : null);
/** Only a web address may become a link out. */
const website = (domain: string | null): Cell | null => {
  if (!domain?.trim()) return null;
  const href = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
  return { text: domain, ...(URL.canParse(href) ? { href } : {}) };
};
const nextStep = (step: NextStep | null): Fields => {
  const need = dealNeed(step);
  return need ? [...field("Needs you", need.title), ...field("Why", need.why)] : [];
};

function linksFrom(id: string, net: Network): RecordView["links"] {
  const node = new Map(net.nodes.map((n) => [n.id, n]));
  return linksOf(id, net).map((g) => ({ label: g.label, to: g.ids.map((i) => ({ id: i, type: node.get(i)!.type, label: node.get(i)!.label })) }));
}

/** An event with its moment, until the list is in order. */
type Dated = Activity & { at: Date };
const inOrder = (events: Dated[]): Activity[] =>
  // Two at one moment: the later one listed first, as it was added.
  events.sort((a, b) => b.at.getTime() - a.at.getTime()).map(({ key, kind, title, lines, meta }) => ({ key, kind, title, lines, meta }));

function talkEvent(t: Talk, day: string): Dated {
  const how = t.introducedName ? `${t.personName} and ${t.introducedName}` : t.personName;
  return {
    key: t.id,
    at: t.at,
    kind: t.introducedName ? "intro" : "talk",
    title: t.summary,
    lines: [...(t.notes?.trim() ? [t.notes.trim()] : []), ...t.promises.map((p) => `${p.done ? "Done" : "Promised"}: ${p.description}`)],
    meta: `${day} · ${INTERACTION_TYPE_LABELS[t.type]} with ${how}`,
  };
}

function moveTitle(stage: DealStage | null): string {
  if (stage === null) return "Taken out of your deal flow";
  if (stage === "new") return "Added to your deal flow";
  if (stage === "won") return "Invested";
  if (stage === "passed") return "Passed";
  if (stage === "lost") return "Lost";
  if (stage === "tracking") return "Tracking, to check back later";
  return `Moved to ${DEAL_STAGE_LABELS[stage]}`;
}

function companyActivity(h: CompanyHistory, { timeZone }: Clock): Activity[] {
  const { company: c } = h.detail;
  const day = (at: Date) => ownerDay(at, timeZone);
  const current = c.dealStageSince?.getTime();
  return inOrder([
    ...h.moves.map((m): Dated => ({
      key: m.id,
      at: m.at,
      kind: "stage",
      title: moveTitle(m.stage),
      // The reason on file belongs to where the deal stands now.
      lines: m.stage === c.dealStage && m.at.getTime() === current && c.passReason ? [c.passReason] : [],
      meta: `${day(m.at)} · Deal`,
    })),
    ...h.asks.flatMap((a): Dated[] => [
      ...(a.closedAt ? [{ key: `${a.id}-closed`, at: a.closedAt, kind: "ask" as const, title: `${a.status === "done" ? "Answered" : "Dropped"}: ${a.title}`, lines: [], meta: `${day(a.closedAt)} · Ask` }] : []),
      ...a.people.flatMap((p) => (p.introducedAt ? [{ key: p.id, at: p.introducedAt, kind: "intro" as const, title: `You introduced ${p.name}`, lines: [`For: ${a.title}`], meta: `${day(p.introducedAt)} · Ask` }] : [])),
      { key: a.id, at: a.openedAt, kind: "ask", title: `Asked for: ${a.title}`, lines: a.detail ? [a.detail] : [], meta: `${day(a.openedAt)} · Ask` },
    ]),
    ...h.talks.map((t) => talkEvent(t, day(t.at))),
  ]);
}

/** A company, or the deal it carries: the same history, led by different facts. */
export function companyRecord(type: "company" | "deal", h: CompanyHistory, net: Network, clock: Clock): RecordView {
  const { company: c, people, source, lead, step } = h.detail;
  const { now, timeZone } = clock;
  const here = people.filter((p) => !p.archivedAt);
  const spoke = people.reduce<Date | null>((last, p) => (p.lastSpokeAt && (!last || p.lastSpokeAt > last) ? p.lastSpokeAt : last), null);
  const stage = c.dealStage;
  const stageField = stage ? field("Stage", DEAL_STAGE_LABELS[stage]) : [];
  const round = field("Round", c.round && ROUND_LABELS[c.round]);
  const shared = [...field("Last contact", spoke && daysAgo(spoke, timeZone, now)), ...field("Updated", ownerDay(c.updatedAt, timeZone))];
  const fields =
    type === "deal"
      ? [
          ...stageField,
          ...(stage && c.dealStageSince ? field("At this stage", stageAge(stage, daysSince(c.dealStageSince, now, timeZone))) : []),
          ...field("Raising", c.raisingUsd != null ? usd(c.raisingUsd) : null),
          ...nextStep(step),
          ...field("Check back", c.revisitOn && shortDay(c.revisitOn)),
          ...field("Why it ended", c.passReason),
          ...field("Company", { text: c.name, href: `/companies/${c.id}` }),
          ...field("Lead contact", person(lead)),
          ...field("Sent by", person(source)),
          ...round,
          ...field("Sector", c.sector),
          ...shared,
        ]
      : [
          ...field("Kind", COMPANY_KIND_LABELS[c.kind]),
          ...stageField,
          ...round,
          ...nextStep(step),
          ...field("Sector", c.sector),
          ...field("Location", c.location),
          ...field("Website", website(c.domain)),
          ...shared,
        ];
  const open = h.asks.filter((a) => a.status === "open");
  const node = type === "deal" ? dealNode(c.id) : companyNode(c.id);
  return {
    id: node,
    type,
    title: type === "deal" ? `${c.name} deal` : c.name,
    subtitle: type === "deal" ? here.map((p) => p.fullName).join(", ") : [COMPANY_KIND_LABELS[c.kind], roundAndSector(c)].filter(Boolean).join(" · "),
    href: `/companies/${c.id}`,
    editHref: c.archivedAt ? null : `/companies/${c.id}/edit`,
    fields,
    sections: [...section("Notes", c.notes), ...section("What they need", ...open.map((a) => (a.detail ? `${a.title}: ${a.detail}` : a.title)))],
    links: linksFrom(node, net),
    people: here.map((p) => ({ id: personNode(p.id), name: p.fullName, detail: [p.title, HEALTH_LABELS[p.health]].filter(Boolean).join(" · "), spoke: lastSpoke(p.lastSpokeAt, now, timeZone) })),
    activity: companyActivity(h, clock),
  };
}

export function personRecord(p: PersonDetail, step: NextStep | null, intros: { id: string; company: string; title: string; at: Date }[], net: Network, { now, timeZone }: Clock): RecordView {
  const day = (at: Date) => ownerDay(at, timeZone);
  const node = personNode(p.id);
  const company = p.company ? { text: p.company, ...(p.companyId ? { href: `/companies/${p.companyId}` } : {}) } : null;
  return {
    id: node,
    type: "person",
    title: p.fullName,
    subtitle: [p.title, p.company].filter(Boolean).join(" at "),
    href: `/people/${p.id}`,
    editHref: p.archivedAt ? null : `/people/${p.id}/edit`,
    fields: [
      ...field("Relationship health", { text: HEALTH_LABELS[p.health], health: p.health }),
      ...field("Last contact", p.lastInteractionAt && daysAgo(p.lastInteractionAt, timeZone, now)),
      ...field("Schedule", p.cadenceDays ? `Every ${plural(p.cadenceDays, "day")}` : null),
      ...nextStep(step),
      ...field("Company", company),
      ...field("Roles", ROLE_ORDER.filter((r) => p.roles.includes(r)).map((r) => ROLE_LABELS[r]).join(", ")),
      ...field("LP stage", p.lpStage && LP_STAGE_LABELS[p.lpStage]),
      ...field("Commitment", p.lpCommitmentUsd != null ? usd(p.lpCommitmentUsd) : null),
      ...field("Location", p.location),
      ...field("Email", p.email ? { text: p.email, href: `mailto:${p.email}` } : null),
      ...field("Phone", p.phone ? { text: p.phone, href: `tel:${p.phone.replace(/[^\d+]/g, "")}` } : null),
      ...field("Labels", p.tags.join(", ")),
      ...field("Updated", day(p.updatedAt)),
    ],
    sections: [...section("Notes", p.notes), ...section("How you met", p.howWeMet), ...section("What your assistant knows", ...p.facts.map((f) => f.fact))],
    links: linksFrom(node, net),
    people: null,
    activity: inOrder([
      ...p.timeline.map((t) =>
        talkEvent(
          { id: t.id, type: t.type, at: t.occurredAt, summary: t.summary, notes: t.notes, personName: t.viaPersonName ?? p.fullName, introducedName: t.viaPersonName ? p.fullName : t.introducedPersonName, promises: t.followUps.map((f) => ({ description: f.description, done: f.completedAt != null })) },
          day(t.occurredAt),
        ),
      ),
      ...intros.map((i): Dated => ({ key: i.id, at: i.at, kind: "intro", title: `You introduced them to ${i.company}`, lines: [`For: ${i.title}`], meta: `${day(i.at)} · Ask` })),
      ...(p.lpStage && p.lpStageSince ? [{ key: "lp", at: p.lpStageSince, kind: "stage" as const, title: `LP stage: ${LP_STAGE_LABELS[p.lpStage]}`, lines: [], meta: `${day(p.lpStageSince)} · Raise` }] : []),
    ]),
  };
}
