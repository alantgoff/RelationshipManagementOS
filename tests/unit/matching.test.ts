import { describe, expect, it } from "vitest";
import { matchWords, suggestCandidates, type AskToMatch, type PersonToMatch } from "@/domain/matching";

/** Spec 0008 section 2 (PS-3): who might help, with exact scores, and nobody on a weak guess. */

const NOW = new Date("2026-09-24T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const OKAPI = { id: "okapi", sector: "Logistics" };

function person(id: string, over: Partial<PersonToMatch> = {}): PersonToMatch {
  return {
    id,
    roles: [],
    title: null,
    tags: [],
    companyId: null,
    company: null,
    companyKind: null,
    companySector: null,
    notes: null,
    howWeMet: null,
    // Due: neither warm nor cold, so warmth adds nothing unless a test says so.
    health: "due",
    lastContactAt: daysAgo(60),
    archived: false,
    ...over,
  };
}
const hire: AskToMatch = { kind: "hire", title: "VP Sales", detail: null };
const suggest = (ask: AskToMatch, people: PersonToMatch[], taken: string[] = []) => suggestCandidates(ask, OKAPI, people, new Set(taken));
const one = (ask: AskToMatch, p: PersonToMatch) => suggest(ask, [p])[0] ?? null;

describe("the words of an ask", () => {
  it("are lower-cased, without common words, seniority or how an ask is phrased", () => {
    expect(matchWords("Intro to a design partner in logistics")).toEqual(["logistic"]);
    expect(matchWords("Looking for companies, and heads of Sales!")).toEqual(["sale"]);
    expect(matchWords("VP Sales")).toEqual(matchWords("Senior Director, Sales"));
    expect(matchWords("Someone who's led a team and doesn't need hiring help")).toEqual([]);
    // What someone runs is not seniority.
    expect(matchWords("CFO")).toEqual(["cfo"]);
    expect(matchWords(null)).toEqual([]);
  });

  it("read a plural as its singular, and nothing else as the same word", () => {
    const pairs = ["warehouse warehouses", "database databases", "box boxes", "bus buses", "status statuses", "process processes", "movie movies", "factory factories", "cache caches", "analysis analyses", "hero heroes", "fleet fleets", "lease leases"];
    for (const pair of pairs) expect(matchWords(pair), pair).toHaveLength(1);
    for (const pair of ["car care", "plan plane", "gas gap", "base bass"]) expect(matchWords(pair), pair).toHaveLength(2);
  });

  it("keep a round whole: Series A is not Series B, nor pre-seed seed", () => {
    expect(matchWords("Series A leads")).toEqual(["series a"]);
    expect(matchWords("Led two Series-A rounds")).toEqual(["series a"]);
    expect(matchWords("Series A/B or C")).toEqual(["series a", "series b", "series c"]);
    expect(matchWords("Series B and a lead")).toEqual(["series b"]);
    expect(matchWords("Pre-seed, then seed")).toEqual(["pre-seed", "seed"]);
  });
});

describe("who is not offered (spec 0008 section 9)", () => {
  it("someone whose seniority is all that matches", () => {
    for (const title of ["VP Engineering", "Head of Legal", "Partner", "First hire"]) expect(one(hire, person("p", { title, health: "fresh" })), title).toBeNull();
    const pilot: AskToMatch = { kind: "customer", title: "A design partner in logistics", detail: null };
    expect(one(pilot, person("p", { title: "Partner, Design", health: "fresh" }))).toBeNull();
    expect(one(pilot, person("p", { title: "Logistics lead" }))?.score).toBe(3);
  });

  it("an investor of another round, on the strength of the round", () => {
    const a: AskToMatch = { kind: "investor", title: "Series A leads", detail: null };
    expect(one(a, person("p", { notes: "Writes Series B checks", tags: ["Series B"] }))).toBeNull();
    expect(one(a, person("p", { roles: ["co_investor"], notes: "Led two series a rounds" }))).toEqual({ personId: "p", score: 4, reason: "Investor · your notes mention Series A" });
  });

  it("someone whose company only says what every ask of this kind says", () => {
    expect(one({ kind: "investor", title: "Venture funds", detail: null }, person("p", { title: "Fund operations", company: "Hollin Ventures", health: "fresh" }))).toBeNull();
    // On another kind the same word is about something.
    expect(one({ kind: "hire", title: "Customer success", detail: null }, person("p", { title: "Customer Success" }))?.score).toBe(6);
  });
});

describe("fit: the role that usually helps", () => {
  it("is worth 3, by kind of ask", () => {
    const fit = (kind: AskToMatch["kind"], role: PersonToMatch["roles"][number]) => one({ kind, title: "Something", detail: null }, person("p", { roles: [role] }))?.score ?? null;
    expect(fit("hire", "operator")).toBe(3);
    expect(fit("customer", "corporate")).toBe(3);
    expect(fit("investor", "co_investor")).toBe(3);
    expect(fit("advice", "mentor")).toBe(3);
    expect(fit("advice", "operator")).toBe(3);
    expect(fit("advice", "founder")).toBe(3);
    // The wrong role for the ask is no reason, and "other" asks have no usual helper.
    expect(fit("hire", "corporate")).toBeNull();
    expect(fit("other", "operator")).toBeNull();
  });

  it("an investor at a fund is worth 2 more on an investor ask", () => {
    const leads: AskToMatch = { kind: "investor", title: "Series A leads", detail: null };
    expect(one(leads, person("p", { roles: ["co_investor"], company: "Northstar Ventures", companyId: "n", companyKind: "investor" }))).toEqual({
      personId: "p",
      score: 5,
      reason: "Investor · Northstar Ventures",
    });
    expect(one(hire, person("p", { roles: ["operator"], company: "Northstar Ventures", companyId: "n", companyKind: "investor" }))?.score).toBe(3);
  });
});

describe("words", () => {
  it("3 for a word in their title or tags, 2 in their company's name or sector, 1 in notes or how you met", () => {
    expect(one(hire, person("p", { title: "VP of Sales", company: "Northwind", companyId: "n" }))).toEqual({ personId: "p", score: 3, reason: "VP of Sales at Northwind" });
    expect(one(hire, person("p", { tags: ["sales"] }))).toEqual({ personId: "p", score: 3, reason: "tagged sales" });
    expect(one({ kind: "other", title: "Logistics intro", detail: null }, person("p", { company: "Hollin Logistics", companyId: "h", health: "fresh" }))).toEqual({
      personId: "p",
      score: 3,
      reason: "Hollin Logistics",
    });
    expect(one({ kind: "other", title: "Pricing, churn and packaging", detail: null }, person("p", { notes: "Rebuilt pricing and packaging twice; knows churn cold" }))).toEqual({
      personId: "p",
      score: 3,
      reason: "your notes mention pricing and churn",
    });
  });

  it("each word counts once, where it matches best, and words give at most 9", () => {
    // "sales" is in the title (3) and the notes (1): 3, not 4.
    expect(one(hire, person("p", { title: "Sales lead", notes: "Sales, sales, sales" }))?.score).toBe(3);
    const long: AskToMatch = { kind: "other", title: "Head of enterprise sales marketing growth", detail: "pricing" };
    expect(one(long, person("p", { title: "Head of enterprise sales, marketing and growth", tags: ["pricing"] }))?.score).toBe(9);
  });

  it("reads the detail as well as the title", () => {
    const ask: AskToMatch = { kind: "hire", title: "First sales hire", detail: "Someone who has sold to warehouses" };
    expect(one(ask, person("p", { roles: ["operator"], tags: ["warehouses"] }))).toEqual({ personId: "p", score: 6, reason: "Operator · tagged warehouses" });
  });
});

describe("sector and warmth", () => {
  it("are not a reason by themselves: a founder you just met in the same sector is not suggested for a sales hire", () => {
    const ravi = person("ravi", { roles: ["founder"], title: "CEO", company: "Fennel", companySector: "Logistics", health: "fresh" });
    expect(one(hire, ravi)).toBeNull();
    // One word that fits is enough to make them worth asking, and the sector then counts.
    expect(one(hire, { ...ravi, notes: "Knows every sales leader in freight" })).toMatchObject({ score: 4, reason: "CEO at Fennel · also in Logistics · your notes mention sales" });
  });

  it("the same sector as the asking company is worth 2, whatever the case", () => {
    expect(one(hire, person("p", { roles: ["operator"], title: "COO", company: "Hollin", companyId: "h", companySector: "logistics" }))).toEqual({
      personId: "p",
      score: 5,
      reason: "Operator · COO at Hollin · also in logistics",
    });
    expect(suggestCandidates(hire, { id: "okapi", sector: null }, [person("p", { roles: ["operator"], companySector: "Logistics" })])[0].score).toBe(3);
  });

  it("fresh or warm adds 1; cold or never contacted takes 1 away, which can drop someone off the list", () => {
    const op = (health: PersonToMatch["health"]) => one(hire, person("p", { roles: ["operator"], health }))?.score ?? null;
    expect(op("fresh")).toBe(4);
    expect(op("warm")).toBe(4);
    expect(op("due")).toBe(3);
    expect(op("no_cadence")).toBe(3);
    expect(op("cold")).toBeNull();
    expect(op("never")).toBeNull();
    // On no schedule, someone never spoken to is still a stranger.
    expect(one(hire, person("p", { roles: ["operator"], health: "no_cadence", lastContactAt: null }))).toBeNull();
  });
});

describe("the list", () => {
  it("is the spec's example: role, where they work, what they are tagged", () => {
    const ines = person("ines", { roles: ["operator"], title: "VP Sales", company: "Northwind", companyId: "n", tags: ["sales", "b2b"], health: "warm" });
    // Fit 3, "sales" in the title 3, warm 1.
    expect(suggest(hire, [ines])).toEqual([{ personId: "ines", score: 7, reason: "Operator · VP Sales at Northwind" }]);
    const tagged = person("t", { roles: ["operator"], title: "COO", company: "Northwind", companyId: "n", tags: ["sales"], health: "warm" });
    expect(suggest(hire, [tagged])).toEqual([{ personId: "t", score: 7, reason: "Operator · COO at Northwind · tagged sales" }]);
  });

  it("never names someone at the asking company, an archived person or an existing candidate", () => {
    const fits = { roles: ["operator" as const], title: "VP Sales" };
    const people = [person("inside", { ...fits, companyId: "okapi", company: "Okapi" }), person("gone", { ...fits, archived: true }), person("taken", fits), person("free", fits)];
    expect(suggest(hire, people, ["taken"]).map((s) => s.personId)).toEqual(["free"]);
  });

  it("is at most five, best first, and ties go to whoever was spoken to most recently", () => {
    const people = [
      person("a", { roles: ["operator"], lastContactAt: daysAgo(40) }),
      person("b", { roles: ["operator"], lastContactAt: daysAgo(5) }),
      person("c", { roles: ["operator"], lastContactAt: daysAgo(120) }),
      person("d", { roles: ["operator"], title: "VP Sales", tags: ["sales"], health: "warm" }),
      person("e", { roles: ["operator"], tags: ["sales"] }),
      person("f", { roles: ["operator"], lastContactAt: daysAgo(90) }),
    ];
    expect(suggest(hire, people).map((s) => [s.personId, s.score])).toEqual([["d", 7], ["e", 6], ["b", 3], ["a", 3], ["f", 3]]);
  });

  it("returns nobody rather than a weak guess", () => {
    const people = [person("a", { health: "fresh" }), person("b", { notes: "Met at a sales conference" }), person("c", { company: "Hollin", companyId: "h", companySector: "Logistics" })];
    expect(suggest(hire, people)).toEqual([]);
  });
});
