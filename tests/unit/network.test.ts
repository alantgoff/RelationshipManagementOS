import { describe, expect, it } from "vitest";
import { buildNetwork, linksOf, networkOn, type NetworkInput } from "@/domain/network";
import { layoutNetwork } from "@/domain/network-layout";

/** Spec 0009 section 1: what is linked to what, and the day each appears. */

const person = (id: string, day: number, companyId: string | null = null) => ({ id, name: id, detail: "", companyId, day });
const company = (id: string, day: number, deal: NetworkInput["companies"][number]["deal"] = null) => ({ id, name: id, detail: "", day, deal });
const deal = (o: Partial<NonNullable<NetworkInput["companies"][number]["deal"]>> = {}) => ({ detail: "", isNew: false, sinceDay: null, sourcePersonId: null, ...o });
const build = (o: Partial<NetworkInput>) => buildNetwork({ today: 100, people: [], companies: [], intros: [], helpers: [], ...o });
const linkText = (o: Partial<NetworkInput>) => build(o).links.map((l) => `${l.from} ${l.kind} ${l.to} @${l.day}`);
const dayOf = (o: Partial<NetworkInput>, id: string) => build(o).nodes.find((n) => n.id === id)?.day;

describe("IN-1: links", () => {
  it("links a founder, the company, its deal and who sent it", () => {
    expect(linkText({ people: [person("mateo", 10, "petrel"), person("paul", 5)], companies: [company("petrel", 10, deal({ sourcePersonId: "paul" }))] })).toEqual([
      "person:mateo works_at company:petrel @10",
      "deal:petrel deal company:petrel @10",
      "person:paul sent deal:petrel @10",
    ]);
  });

  it("never credits a deal to someone who works there", () => {
    expect(linkText({ people: [person("mateo", 1, "petrel")], companies: [company("petrel", 1, deal({ sourcePersonId: "mateo" }))] }).join()).not.toContain("sent");
  });

  it("leaves out a link to a record that is not shown", () => {
    expect(linkText({ people: [person("a", 1, "gone")], intros: [{ personId: "a", introducedId: "gone", byOwner: false, day: 2 }], helpers: [{ personId: "gone", companyId: "gone", day: 2 }] })).toEqual([]);
  });

  it("keeps the earliest of a repeated link, and the owner's own intro is one link whichever way it was logged", () => {
    const people = [person("a", 1), person("b", 1)];
    expect(linkText({ people, intros: [{ personId: "a", introducedId: "b", byOwner: false, day: 9 }, { personId: "a", introducedId: "b", byOwner: false, day: 4 }] })).toEqual(["person:a introduced person:b @4"]);
    expect(linkText({ people, intros: [{ personId: "a", introducedId: "b", byOwner: true, day: 4 }, { personId: "b", introducedId: "a", byOwner: true, day: 9 }] })).toEqual(["person:a you_introduced person:b @4"]);
  });
});

describe("IN-2: days", () => {
  it("a company appears with whichever came first: its record, its deal's stage or its first person", () => {
    expect(dayOf({ companies: [company("c", 50)] }, "company:c")).toBe(50);
    expect(dayOf({ companies: [company("c", 50)], people: [person("a", 30, "c"), person("b", 40, "c")] }, "company:c")).toBe(30);
    expect(dayOf({ companies: [company("c", 50, deal({ sinceDay: 20 }))] }, "company:c")).toBe(20);
  });

  it("a deal still at New appears the day it was set; a later one with its company", () => {
    const people = [person("a", 30, "c")];
    expect(dayOf({ people, companies: [company("c", 50, deal({ isNew: true, sinceDay: 60 }))] }, "deal:c")).toBe(60);
    expect(dayOf({ people, companies: [company("c", 50, deal({ sinceDay: 60 }))] }, "deal:c")).toBe(30);
  });

  it("a day ahead counts as today, and a link never comes before its ends", () => {
    expect(dayOf({ people: [person("a", 140)] }, "person:a")).toBe(100);
    expect(linkText({ people: [person("a", 1), person("b", 60)], intros: [{ personId: "a", introducedId: "b", byOwner: false, day: 5 }] })).toEqual(["person:a introduced person:b @60"]);
  });

  it("networkOn shows what had appeared by a day, and IN-3 hides a kind with its links", () => {
    const net = build({ people: [person("a", 10, "c"), person("b", 40, "c")], companies: [company("c", 10, deal())] });
    const on = networkOn(net, 20);
    expect(on.nodes.map((n) => n.id)).toEqual(["person:a", "company:c", "deal:c"]);
    expect(on.links).toHaveLength(2);
    const without = networkOn(net, 100, new Set(["company"] as const));
    expect(without.nodes.map((n) => n.type)).toEqual(["person", "person", "deal"]);
    expect(without.links).toEqual([]);
  });
});

it("IN-5: a node's links read from its own side", () => {
  const net = build({
    people: [person("paul", 1), person("jules", 1, "salt"), person("dana", 1)],
    companies: [company("salt", 1, deal({ sourcePersonId: "paul" }))],
    intros: [{ personId: "paul", introducedId: "jules", byOwner: false, day: 1 }],
    helpers: [{ personId: "dana", companyId: "salt", day: 1 }],
  });
  expect(linksOf("person:paul", net)).toEqual([{ label: "Sent you", ids: ["deal:salt"] }, { label: "Introduced you to", ids: ["person:jules"] }]);
  expect(linksOf("person:jules", net)).toEqual([{ label: "Works at", ids: ["company:salt"] }, { label: "Introduced by", ids: ["person:paul"] }]);
  expect(linksOf("company:salt", net)).toEqual([
    { label: "Works here", ids: ["person:jules"] },
    { label: "Deal", ids: ["deal:salt"] },
    { label: "You introduced them to", ids: ["person:dana"] },
  ]);
});

describe("layout", () => {
  const net = build({ people: Array.from({ length: 40 }, (_, i) => person(`p${i}`, 1, `c${i % 10}`)), companies: Array.from({ length: 15 }, (_, i) => company(`c${i}`, 1, deal())) });

  it("gives the same network the same picture, with no two nodes touching", () => {
    const placed = layoutNetwork(net);
    expect(layoutNetwork(net)).toEqual(placed);
    for (const [i, a] of placed.nodes.entries()) {
      for (const b of placed.nodes.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
    }
  });

  it("copes with nobody, and with one", () => {
    expect(layoutNetwork(build({})).nodes).toEqual([]);
    expect(layoutNetwork(build({ people: [person("a", 1)] })).nodes).toHaveLength(1);
  });
});
