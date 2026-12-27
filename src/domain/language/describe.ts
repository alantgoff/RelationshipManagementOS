import { COMPANY_KIND_LABELS, DEAL_STAGE_LABELS, INTERACTION_TYPE_LABELS, ROLE_LABELS, ROUND_LABELS } from "@/domain/enums";
import { addDays } from "@/lib/time";
import type { CapturePlan, CompanyFacts, PersonRef, PlanItem, PreviewLine, Span } from "./types";

/** The lines every surface shows for a plan (spec 0006 sections 1 and 6). */

/** "Wed Sep 23"; the year is added only when the day is most of a year away. */
export function shortDay(date: string, today: string): string {
  const far = date >= addDays(today, 365) || date <= addDays(today, -365);
  const d = new Date(`${date}T12:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { timeZone: "UTC", ...o });
  return `${part({ weekday: "short" })} ${part({ month: "short", day: "numeric" })}${far ? `, ${date.slice(0, 4)}` : ""}`;
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
const stop = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

function facts(f: CompanyFacts): string[] {
  return [f.round && ROUND_LABELS[f.round], f.sector, f.raisingUsd !== undefined && `raising ${usd(f.raisingUsd)}`].filter((x): x is string => Boolean(x));
}

/** `text` is what the owner wrote, for the words beside each line. */
export function describePlan(plan: CapturePlan, today: string, text = ""): PreviewLine[] {
  const day = (d: string) => shortDay(d, today);
  const from = (s: Span) => text.slice(s.start, s.end) || undefined;
  const person = (key: string): string => {
    const p = plan.people.find((x) => x.key === key);
    return p ? nameOf(p) : "them";
  };
  const company = (key: string) => plan.companies.find((c) => c.key === key)?.label ?? "the company";
  const several = plan.people.length > 1;
  const lines: PreviewLine[] = [];

  for (const p of plan.people) {
    const ask = askFor(p);
    if (ask) lines.push(ask);
    if (p.status !== "new" || !p.newPerson) continue;
    const { fullName, title, company: at, roles } = p.newPerson;
    const does = title && at ? `, ${title} at ${at}` : title || at ? `, ${title ?? at}` : "";
    const named = roles?.map((r) => ROLE_LABELS[r]).filter((r) => !title?.toLowerCase().includes(r.toLowerCase()));
    const rhythm = !roles?.length ? ", in touch every month" : named?.length ? `. ${named.join(", ")}` : "";
    // One word is a first name more often than a whole one: the owner can finish it.
    lines.push({ text: `New person: ${fullName}${does}${rhythm}`, from: p.mention, ...(fullName.includes(" ") ? {} : { ask: { key: p.key, kind: "new_name", options: [], name: fullName } }) });
  }
  for (const c of plan.companies) {
    if (c.status === "maybe") {
      lines.push({
        text: `Did you mean ${c.candidate!.label}?`,
        from: c.mention,
        ask: { key: c.label.toLowerCase(), kind: "company", options: [{ id: c.candidate!.id, label: c.candidate!.label }, { id: "new", label: `No, ${c.label} is new` }] },
      });
    }
  }
  const order: Record<PlanItem["kind"], number> = { company: 0, employer: 1, interaction: 2, reminder: 2, complete: 2, fact: 2, deal: 3 };
  for (const i of [...plan.items].sort((a, b) => order[a.kind] - order[b.kind])) lines.push(...itemLines(i));
  for (const w of plan.warnings) if (w.code === "left_alone") lines.push({ text: w.text, tone: "unread" });
  for (const l of plan.leftover) lines.push({ text: `Didn't read: '${l.text}'${l.why ? `. ${l.why}` : ""}`, tone: "unread" });
  return lines;

  function itemLines(i: PlanItem): PreviewLine[] {
    switch (i.kind) {
      case "company": {
        const isNew = !plan.companies.find((c) => c.key === i.company)?.companyId;
        if (isNew) return [{ text: `New company: ${company(i.company)}. ${[COMPANY_KIND_LABELS[i.set.kind ?? "other"], ...facts(i.set)].join(", ")}`, from: from(i.span) }];
        const changed = [
          i.set.round && `${ROUND_LABELS[i.set.round]}${i.was.round ? ` (was ${ROUND_LABELS[i.was.round]})` : ""}`,
          i.set.sector,
          i.set.raisingUsd !== undefined && `raising ${usd(i.set.raisingUsd)}${i.was.raisingUsd !== undefined ? ` (was ${usd(i.was.raisingUsd)})` : ""}`,
        ].filter(Boolean);
        return [{ text: `${company(i.company)}: ${changed.join(", ")}`, from: from(i.span) }];
      }
      case "employer":
        return [{ text: `${person(i.who)} works at ${company(i.company)}`, from: from(i.span) }];
      case "interaction": {
        const when = i.datePhrase ? `${day(i.occurredOn)} (you said '${i.datePhrase}')` : i.occurredOn === today ? "today" : day(i.occurredOn);
        const intro = i.introducedWho ? `${person(i.who)} introduced you to ${person(i.introducedWho)}` : `${person(i.who)}: ${stop(i.summary)} ${INTERACTION_TYPE_LABELS[i.type]}`;
        const guess = i.assumedType ? " (I read this as a meeting)" : "";
        const notes = i.notes ? `. Notes: ${i.notes}` : "";
        return [
          { text: `${intro}, ${when}${guess}${notes}`, from: from(i.span) },
          ...i.followUps.map((f) => ({ text: `You promised${several ? ` ${person(i.who)}` : ""}: ${f.description}, ${f.dueOn ? `due ${day(f.dueOn)}` : "no date"}` })),
        ];
      }
      case "reminder": {
        const assumed = i.assumedDate ? ` (no date given: I'll use ${day(i.dueOn)})` : "";
        const plan = i.planNotPast ? ". That hasn't happened yet, so it's a reminder" : "";
        const line =
          i.flavor === "promise"
            ? `You promised ${person(i.who)}: ${i.reason}, ${i.joins && !i.datePhrase ? "no date" : `due ${day(i.dueOn)}`}`
            : i.flavor === "waiting_on"
              ? `Waiting on ${person(i.who)}: ${i.reason}. I'll remind you ${day(i.dueOn)}`
              : `Reminder about ${person(i.who)}: ${i.reason}, ${day(i.dueOn)}`;
        return [{ text: `${line}${assumed}${plan}`, from: from(i.span) }];
      }
      case "complete":
        return [{ text: `Tick off: ${i.target.text}`, from: from(i.span) }];
      case "fact":
        return [{ text: `Remember about ${person(i.who)}: ${i.fact}`, from: from(i.span) }];
      case "deal": {
        const out: PreviewLine[] = [];
        const moved = i.stage !== i.from;
        // The words the deal was read from sit beside its own line when it has one.
        if (i.source) out.push({ text: `${person(i.source)} sent you ${company(i.company)}`, from: moved || i.revisitOn ? undefined : from(i.span) });
        if (!moved && !i.revisitOn && !i.passReason) return out;
        const label = DEAL_STAGE_LABELS[i.stage];
        const where = i.from === null ? `in your deal flow at ${label}` : moved ? `${label}, was ${DEAL_STAGE_LABELS[i.from]}` : label;
        const back = i.revisitOn ? `, check back ${day(i.revisitOn)}${i.assumedDate ? ` (no date given: I'll use ${day(i.revisitOn)})` : ""}` : "";
        const why = i.passReason ? `. Reason: ${i.passReason}` : "";
        return [...out, { text: `${company(i.company)}: ${where}${back}${why}`, from: from(i.span) }];
      }
    }
  }
}

export const nameOf = (p: PersonRef): string => p.label ?? p.newPerson?.fullName ?? p.mention;

function askFor(p: PersonRef): PreviewLine | null {
  if (p.status === "ambiguous") {
    const options = p.newPerson ? [...p.candidates, { id: "new", label: "Someone new" }] : p.candidates;
    const text = p.key.startsWith("q:") ? `Who do you mean by '${p.mention}'?` : p.key.startsWith("at:") ? `Who ${p.mention.replace(/^someone /, "")}?` : `Which ${p.mention}?`;
    return { text, from: p.mention, ask: { key: p.key, kind: "which", options, ...(p.newPerson ? { name: p.newPerson.fullName } : {}) } };
  }
  if (p.status !== "maybe") return null;
  const [near] = p.candidates;
  if (near) return { text: `Did you mean ${near.label}?`, from: p.mention, ask: { key: p.key, kind: "did_you_mean", options: [near, { id: "new", label: "Someone new" }], name: p.newPerson?.fullName } };
  return { text: `New person: ${p.newPerson!.fullName}, in touch every month`, from: p.mention, ask: { key: p.key, kind: "new_name", options: [], name: p.newPerson!.fullName } };
}
