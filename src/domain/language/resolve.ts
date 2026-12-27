import type { CapturePlan, ConfirmedPerson, ConfirmedPlan, PersonRef, PlanChoices, PlanItem } from "./types";

/**
 * Applies the owner's answers to a plan (spec 0006 section 1). Every person is
 * settled, or the keys still waiting for an answer come back. What this returns
 * is what is saved: the text is not read again.
 */
export function resolvePlan(plan: CapturePlan, choices: PlanChoices = {}): ConfirmedPlan | { missing: string[] } {
  const missing: string[] = plan.companies.filter((c) => c.status === "maybe").map((c) => c.key);
  const people: ConfirmedPerson[] = [];
  /** A "she" that turned out to be someone else in the sentence. */
  const same = new Map<string, string>();
  const labelOf = (id: string, ref: PersonRef) => ref.candidates.find((c) => c.id === id)?.label.replace(/ \(.*\)$/, "") ?? ref.label ?? ref.mention;

  for (const p of plan.people) {
    const choice = choices[p.key];
    if (p.status === "known") {
      people.push({ key: p.key, personId: p.personId!, label: p.label! });
    } else if (choice && "ref" in choice) {
      if (plan.people.some((x) => x.key === choice.ref && x.key !== p.key)) same.set(p.key, choice.ref);
      else missing.push(p.key);
    } else if (choice && "personId" in choice) {
      people.push({ key: p.key, personId: choice.personId, label: labelOf(choice.personId, p) });
    } else if (choice && "create" in choice && choice.create.fullName.trim()) {
      const fullName = choice.create.fullName.trim();
      people.push({ key: p.key, create: { ...p.newPerson, fullName }, label: fullName });
    } else if (p.status === "new" && !choice) {
      people.push({ key: p.key, create: p.newPerson!, label: p.newPerson!.fullName });
    } else missing.push(p.key);
  }
  if (missing.length) return { missing };

  const to = (key: string) => same.get(key) ?? key;
  const items = plan.items.map((i): PlanItem => {
    if (i.kind === "interaction") return { ...i, who: to(i.who), ...(i.introducedWho ? { introducedWho: to(i.introducedWho) } : {}) };
    if (i.kind === "deal") return i.source ? { ...i, source: to(i.source) } : i;
    return "who" in i ? { ...i, who: to(i.who) } : i;
  });
  // A promise to one of several people belongs to the conversation with them.
  for (const i of items) {
    if (i.kind !== "reminder" || !i.joins) continue;
    const at = items.findLastIndex((x) => x.kind === "interaction" && x.who === i.who);
    const talk = items[at];
    if (talk?.kind === "interaction") items[at] = { ...talk, followUps: [...talk.followUps, { description: i.reason, dueOn: i.datePhrase ? i.dueOn : null }] };
  }
  const joined = (i: PlanItem) => i.kind === "reminder" && i.joins && items.some((x) => x.kind === "interaction" && x.who === i.who);
  return { people, companies: plan.companies.map((c) => ({ key: c.key, ...(c.companyId ? { companyId: c.companyId } : {}), label: c.label })), items: items.filter((i) => !joined(i)) };
}
