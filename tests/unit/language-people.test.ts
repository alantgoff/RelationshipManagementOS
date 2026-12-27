import { describe, expect, it } from "vitest";
import { readQuestion } from "@/domain/language/questions";
import { resolvePlan } from "@/domain/language/resolve";
import { addDays } from "@/lib/time";
import { COMPANIES, CORPUS, lines, MEMO, PEOPLE, read, TODAY } from "./language-fixtures";

/** Reading conversations, promises and people from a sentence (spec 0006 section 1). */

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}$']+/gu) ?? [];

describe("conversations and promises", () => {
  it("SS-1 reads a dated meeting and the promise that came with it", () => {
    const plan = read("Coffee with Dana yesterday, send her the memo by Friday");
    expect(plan.confident).toBe(true);
    expect(plan.items).toEqual([
      expect.objectContaining({ kind: "interaction", type: "meeting", occurredOn: "2026-12-25", summary: "Coffee with Dana", followUps: [expect.objectContaining({ description: "Send her the memo", dueOn: "2027-01-01" })] }),
    ]);
  });

  it("SS-5 ticks off the one promise a sentence keeps, and none when two fit", () => {
    expect(read("Sent Dana the memo", { open: [MEMO] }).items.map((i) => i.kind).sort()).toEqual(["complete", "interaction"]);
    expect(read("Sent Dana the memo", { open: [MEMO, { ...MEMO, id: "f2" }] }).items.map((i) => i.kind)).toEqual(["interaction"]);
  });

  it("SS-6 keeps someone else's promise theirs, and never reads a verb as a person", () => {
    const [item] = read("Dana said she'll send the link Monday").items;
    expect(item).toMatchObject({ kind: "reminder", flavor: "waiting_on", dueOn: "2026-12-28" });
    expect(read("Will send the deck").people).toEqual([]);
  });

  it("SS-7 a day that has not come is a flagged reminder", () => {
    const plan = read("Lunch with Dana next Tuesday");
    expect(plan.items).toEqual([expect.objectContaining({ kind: "reminder", flavor: "reminder", planNotPast: true })]);
    expect(plan.confident).toBe(false);
    expect(lines("Lunch with Dana next Tuesday")[0]).toMatch(/That hasn't happened yet, so it's a reminder$/);
  });

  it("adds a word more to the conversation it belongs to", () => {
    expect(read("Met Dana at Nobu last night. She loved the deck.").items).toEqual([expect.objectContaining({ summary: "Met Dana at Nobu", notes: "She loved the deck", occurredOn: "2026-12-25" })]);
  });

  it("names the conversation, not the instruction to log it", () => {
    expect(read("Log the call with Dana").items[0]).toMatchObject({ type: "call", summary: "Call with Dana" });
  });
});

describe("who is meant", () => {
  it("SS-2 asks which of two people, most recent first, and waits", () => {
    const plan = read("Coffee with Priya yesterday");
    expect(plan.people[0]).toMatchObject({ status: "ambiguous", candidates: [{ label: "Priya Shah (Halcyon)" }, { label: "Priya Nair" }] });
    expect(resolvePlan(plan)).toEqual({ missing: [plan.people[0].key] });
    const settled = resolvePlan(plan, { [plan.people[0].key]: { personId: "priya2" } });
    expect(settled).toMatchObject({ people: [{ personId: "priya2", label: "Priya Nair" }] });
  });

  it("never takes a near match silently", () => {
    expect(lines("Coffee with Marcos today")[0]).toBe("Did you mean Marcus Webb (Northwind)?");
  });

  it("asks who a pronoun means when two people were named, and joins the promise to that conversation", () => {
    const plan = read("Lunch with Dana and Marcus on Tuesday, I'll send them the deck");
    const ask = plan.people.find((p) => p.status === "ambiguous")!;
    const marcus = plan.people.find((p) => p.personId === "marcus")!;
    const settled = resolvePlan(plan, { [ask.key]: { ref: marcus.key } });
    if ("missing" in settled) throw new Error("still waiting");
    expect(settled.items).toHaveLength(2);
    expect(settled.items.find((i) => "who" in i && i.who === marcus.key)).toMatchObject({ followUps: [{ description: "Send them the deck", dueOn: null }] });
  });

  it("needs no name on a person's own page", () => {
    expect(read("Coffee yesterday, send them the memo by Friday", { subjectId: "dana" })).toMatchObject({
      confident: true,
      people: [{ personId: "dana" }],
      items: [{ occurredOn: "2026-12-25", followUps: [{ description: "Send them the memo" }] }],
    });
  });

  it("SS-4 reads who introduced whom", () => {
    expect(lines("Paul introduced me to Lena Fox at Benchmark")).toEqual(["New person: Lena Fox, Benchmark, in touch every month", "New company: Benchmark. Other", "Paul Osei introduced you to Lena Fox, today"]);
  });
});

describe("SS-8 nothing is invented", () => {
  it.each(CORPUS)("%s", (text) => {
    const plan = read(text, { open: [MEMO] });
    const said = new Set(words(text));
    const own = (s: string | undefined) => words(s ?? "").forEach((w) => expect(said, `"${w}"`).toContain(w));
    const dates = new Set([TODAY, addDays(TODAY, 7), addDays(TODAY, 90)]);
    for (const i of plan.items) {
      if (i.kind === "interaction") {
        own(i.summary);
        own(i.notes);
        i.followUps.forEach((f) => own(f.description));
        expect(i.occurredOn <= TODAY).toBe(true);
        if (!i.datePhrase) expect(i.occurredOn === TODAY || plan.items.some((x) => x.kind === "interaction" && x.datePhrase && x.occurredOn === i.occurredOn)).toBe(true);
        i.followUps.forEach((f) => f.dueOn && expect(text).toContain(f.duePhrase!));
      }
      if (i.kind === "reminder") {
        own(i.reason);
        if (!i.datePhrase) expect(dates).toContain(i.dueOn);
      }
      if (i.kind === "fact") own(i.fact);
      if (i.kind === "deal") own(i.passReason);
      if (i.kind === "complete") expect(i.target).toEqual(MEMO);
    }
    for (const p of plan.people) {
      if (p.personId) expect(PEOPLE.map((k) => k.id)).toContain(p.personId);
      if (p.newPerson) own(p.newPerson.fullName);
    }
    for (const c of plan.companies) {
      if (c.companyId) expect(COMPANIES.map((k) => k.id)).toContain(c.companyId);
      else own(c.label);
    }
  });
});

describe("questions are never saved", () => {
  it.each([
    ["who needs me?", { kind: "this_week" }],
    ["who's going cold", { kind: "this_week" }],
    ["what did I promise", { kind: "this_week" }],
    ["when did I last see Dana?", { kind: "person", personId: "dana" }],
    ["what is the weather", { kind: "unknown" }],
    ["Coffee with Dana yesterday", null],
  ])("%s", (text, expected) => expect(readQuestion(text, PEOPLE)).toEqual(expected));
});
