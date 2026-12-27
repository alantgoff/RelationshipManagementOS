/**
 * The owner's network as a graph (spec 0009 section 1): people, companies and
 * deals, and how they are linked. Pure. A day is a whole number of days, so a
 * slider can step through them.
 */

export const NODE_TYPES = ["person", "company", "deal"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export type LinkKind = "works_at" | "deal" | "sent" | "introduced" | "you_introduced";

export interface NetworkNode {
  id: string;
  type: NodeType;
  label: string;
  /** One line of facts: "CEO at Halcyon". */
  detail: string;
  /** The page it is edited on. */
  href: string;
  /** The day it appears. */
  day: number;
}

export interface NetworkLink {
  from: string;
  to: string;
  kind: LinkKind;
  day: number;
}

export interface Network {
  nodes: NetworkNode[];
  links: NetworkLink[];
}

export interface NetworkInput {
  today: number;
  people: { id: string; name: string; detail: string; companyId: string | null; day: number }[];
  companies: {
    id: string;
    name: string;
    detail: string;
    day: number;
    deal: { detail: string; isNew: boolean; sinceDay: number | null; sourcePersonId: string | null } | null;
  }[];
  intros: { personId: string; introducedId: string; byOwner: boolean; day: number }[];
  /** People the owner introduced to a company, for something it asked for. */
  helpers: { personId: string; companyId: string; day: number }[];
}

export const personNode = (id: string) => `person:${id}`;
export const companyNode = (id: string) => `company:${id}`;
export const dealNode = (id: string) => `deal:${id}`;

/** How a link reads from each of its ends, as a heading over the names at the other. */
const LINK_LABELS: Record<LinkKind, { from: string; to: string }> = {
  works_at: { from: "Works at", to: "Works here" },
  deal: { from: "Company", to: "Deal" },
  sent: { from: "Sent you", to: "Sent by" },
  introduced: { from: "Introduced you to", to: "Introduced by" },
  you_introduced: { from: "You introduced them to", to: "You introduced them to" },
};

export function buildNetwork(input: NetworkInput): Network {
  const { today, people, companies } = input;
  const nodes = new Map<string, NetworkNode>();
  const add = (n: NetworkNode) => nodes.set(n.id, { ...n, day: Math.min(n.day, today) });

  const firstPersonDay = new Map<string, number>();
  for (const p of people) {
    add({ id: personNode(p.id), type: "person", label: p.name, detail: p.detail, href: `/people/${p.id}`, day: p.day });
    if (p.companyId) firstPersonDay.set(p.companyId, Math.min(p.day, firstPersonDay.get(p.companyId) ?? p.day));
  }
  for (const c of companies) {
    const href = `/companies/${c.id}`;
    const day = Math.min(c.day, firstPersonDay.get(c.id) ?? c.day, c.deal?.sinceDay ?? c.day);
    add({ id: companyNode(c.id), type: "company", label: c.name, detail: c.detail, href, day });
    if (c.deal) {
      const dealDay = c.deal.isNew ? (c.deal.sinceDay ?? day) : day;
      add({ id: dealNode(c.id), type: "deal", label: `${c.name} deal`, detail: c.deal.detail, href, day: dealDay });
    }
  }

  const links = new Map<string, NetworkLink>();
  /** Skips a link whose other end is not shown (archived, or not the owner's), and keeps the earliest of a repeated one. */
  const link = (from: string, to: string, kind: LinkKind, day = 0) => {
    const [a, b] = [nodes.get(from), nodes.get(to)];
    if (!a || !b || a === b) return;
    const shown = Math.min(Math.max(day, a.day, b.day), today);
    const ends = kind === "you_introduced" ? [from, to].sort() : [from, to];
    const key = `${kind}|${ends.join("|")}`;
    const seen = links.get(key);
    if (!seen || shown < seen.day) links.set(key, { from, to, kind, day: shown });
  };

  const worksAt = new Map(people.map((p) => [p.id, p.companyId]));
  for (const p of people) if (p.companyId) link(personNode(p.id), companyNode(p.companyId), "works_at");
  for (const c of companies) {
    if (!c.deal) continue;
    link(dealNode(c.id), companyNode(c.id), "deal");
    const source = c.deal.sourcePersonId;
    if (source && worksAt.get(source) !== c.id) link(personNode(source), dealNode(c.id), "sent");
  }
  for (const i of input.intros) link(personNode(i.personId), personNode(i.introducedId), i.byOwner ? "you_introduced" : "introduced", i.day);
  for (const h of input.helpers) link(personNode(h.personId), companyNode(h.companyId), "you_introduced", h.day);

  return { nodes: [...nodes.values()], links: [...links.values()] };
}

/** What had appeared by `day`, without the hidden kinds. A link needs both its ends. */
export function networkOn<N extends NetworkNode>(net: { nodes: N[]; links: NetworkLink[] }, day: number, hidden: ReadonlySet<NodeType> = new Set()): { nodes: N[]; links: NetworkLink[] } {
  const nodes = net.nodes.filter((n) => n.day <= day && !hidden.has(n.type));
  const shown = new Set(nodes.map((n) => n.id));
  return { nodes, links: net.links.filter((l) => l.day <= day && shown.has(l.from) && shown.has(l.to)) };
}

export interface LinkGroup {
  label: string;
  /** The nodes at the other end, by name. */
  ids: string[];
}

/** A node's links, grouped by how they read from its side, in the order of LINK_LABELS. */
export function linksOf(id: string, net: Network): LinkGroup[] {
  const name = new Map(net.nodes.map((n) => [n.id, n.label]));
  const groups = new Map<string, Set<string>>();
  for (const kind of Object.keys(LINK_LABELS) as LinkKind[]) {
    for (const l of net.links) {
      if (l.kind !== kind || (l.from !== id && l.to !== id)) continue;
      const out = l.from === id;
      const label = LINK_LABELS[kind][out ? "from" : "to"];
      groups.set(label, (groups.get(label) ?? new Set()).add(out ? l.to : l.from));
    }
  }
  return [...groups].map(([label, ids]) => ({ label, ids: [...ids].sort((a, b) => (name.get(a) ?? "").localeCompare(name.get(b) ?? "")) }));
}
