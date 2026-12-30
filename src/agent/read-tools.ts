import { and, desc, eq, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memoryFacts, people } from "@/db/schema";
import { CANDIDATE_STATE_LABELS, COMPANY_KIND_LABELS, DEAL_STAGE_LABELS } from "@/domain/enums";
import type { NextStep } from "@/domain/next-steps";
import { ago } from "@/domain/phrases";
import { localDate } from "@/lib/time";
import { companyAsks, helpingWith } from "@/server/queries/asks";
import { getDashboard } from "@/server/queries/dashboard";
import { dealsFor } from "@/server/queries/deal-snapshots";
import { listPeople, type PersonRow } from "@/server/queries/people";
import { nextStepsFor, thisWeek } from "@/server/queries/next-steps";
import { getPerson } from "@/server/queries/person";
import { ownerFeatures } from "@/server/queries/progress";
import { personLine, resolvePerson, shortId, ToolUserError, type Args, type ToolContext, type ToolOutcome } from "./tool-kit";

/** Read-only tools: they never change records, so they record no undo. */

const MAX_DUE_ITEMS = 10;
/** People who can wait are counted, and only the first few are named. */
const MAX_LATER_NAMES = 3;
/** Someone who sends many deals has the latest to move listed; the rest are counted. */
const MAX_DEALS_SENT = 6;

/** An ask lists who is on it this far; the rest are counted. */
const MAX_ON_ASK = 5;

/** A step that comes from a company: what its deal asks (spec 0007), the word owed to whoever sent it, or what it needs (spec 0008). */
export const isCompanyStep = (s: NextStep | undefined): boolean => s?.kind === "deal" || s?.kind === "source_loop" || s?.kind === "ask";

/** What a step suggests, when it says more than "reach out" (spec 0004). */
export const specificTitle = (s: NextStep | undefined): string | null => (s && !s.generic && s.kind !== "all_good" ? s.title : null);

/** The newest `max` things remembered about each of these people, looked up by person id. */
export async function factsAbout(userId: string, who: { id: string }[], max: number): Promise<(personId: string) => string[]> {
  if (!who.length) return () => [];
  const facts = await getDb()
    .select({ personId: memoryFacts.personId, fact: memoryFacts.fact })
    .from(memoryFacts)
    .where(and(eq(memoryFacts.userId, userId), inArray(memoryFacts.personId, who.map((p) => p.id)), isNull(memoryFacts.validTo)))
    .orderBy(desc(memoryFacts.createdAt));
  return (personId) => facts.filter((f) => f.personId === personId).slice(0, max).map((f) => f.fact);
}

/** Words of a search text: letters and digits, so "priya@acme.com" yields priya, acme, com. */
const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export async function findPeople(a: Args<"find_people">, ctx: ToolContext): Promise<ToolOutcome> {
  const terms = words(a.query).filter((t) => t.length >= 2);
  if (terms.length === 0) throw new ToolUserError("query is too short; give a name, company or keyword.");
  const limit = a.limit ?? 8;
  const longest = [...terms].sort((x, y) => y.length - x.length)[0];
  const candidates = await listPeople({ q: longest, role: a.role, sort: "name" }, ctx.now);
  // Every term must start a word ("ana" finds Ana, not Diana or Managing Partner).
  const haystack = (p: PersonRow) => words([p.fullName, p.preferredName, p.company, p.email, p.title, p.location, ...p.tags].filter(Boolean).join(" "));
  let rows = candidates.filter((p) => {
    const hay = haystack(p);
    return terms.every((t) => hay.some((w) => w.startsWith(t)));
  });
  const partial = rows.length === 0;
  if (partial) rows = candidates;
  if (a.health) rows = rows.filter((p) => p.health === a.health);
  if (rows.length === 0) {
    return {
      ok: true,
      text: `No one matches "${a.query}"${a.role ? ` with role ${a.role}` : ""}. If this is someone new, confirm the details with the owner or use create_person.`,
      summary: `Searched "${a.query}": no match`,
    };
  }
  const shown = rows.slice(0, limit);
  const more = rows.length > shown.length ? `\n…and ${rows.length - shown.length} more; narrow the query.` : "";
  const list = shown.map((p) => `- ${personLine(p, ctx.tz)}`).join("\n");
  if (partial) {
    return {
      ok: true,
      text: `No exact match for "${a.query}". Partial matches on "${longest}" only:\n${list}${more}\nIf none of these is who the owner means, it may be someone new: confirm with the owner, then create_person.`,
      summary: `Searched "${a.query}": no exact match, ${rows.length} partial`,
    };
  }
  const found = `${rows.length} match${rows.length === 1 ? "" : "es"}`;
  return { ok: true, text: `${found}:\n${list}${more}`, summary: `Searched "${a.query}": ${found}` };
}

/** A step as the person's page words it. A suggested schedule adds the days its one-tap button sets ("every 6 weeks" is 45). */
const stepText = (s: NextStep) => `${s.title} (${s.why})${s.suggestedCadence ? ` · cadence_days ${s.suggestedCadence.days}` : ""}`;

/** What their company needs and who is on it, and what they are helping others with (spec 0008 section 6). */
async function askLines(personId: string, companyId: string | null, now: Date): Promise<string[]> {
  const [asks, helping] = await Promise.all([companyId ? companyAsks(companyId, now) : null, helpingWith(personId, now)]);
  const lines: string[] = [];
  if (asks?.open.length) {
    lines.push("What their company needs:");
    for (const a of asks.open) {
      const on = a.candidates.slice(0, MAX_ON_ASK).map((c) => `${c.name} (${CANDIDATE_STATE_LABELS[c.state].toLowerCase()})`);
      if (a.candidates.length > on.length) on.push(`and ${a.candidates.length - on.length} more`);
      const might = a.helpers.slice(0, 3).map((h) => `${h.name} (${h.reason})`);
      const who = on.length ? `on it: ${on.join(", ")}` : might.length ? `nobody on it yet; might help: ${might.join(", ")}` : "nobody on it yet";
      lines.push(`- ${a.title}, taken on ${ago(a.daysOpen)}; ${who}`);
    }
  }
  const live = helping.filter((h) => h.status === "open");
  if (live.length) lines.push(`Helping with: ${live.map((h) => `${h.title} for ${h.company} (${CANDIDATE_STATE_LABELS[h.state].toLowerCase()})`).join(", ")}`);
  return lines;
}

export async function personDossier(id: string, ctx: ToolContext): Promise<string> {
  const p = await getPerson(id, ctx.now);
  if (!p) throw new ToolUserError("Person not found.");
  const facts = await getDb()
    .select()
    .from(memoryFacts)
    .where(and(eq(memoryFacts.userId, ctx.userId), eq(memoryFacts.personId, id), isNull(memoryFacts.validTo)))
    .orderBy(desc(memoryFacts.createdAt))
    .limit(12);
  const row: PersonRow = { ...p, lastSummary: null };
  const lines = [personLine(row, ctx.tz)];
  // The same next step the owner sees on the person's page (spec 0004).
  if (!p.archivedAt) {
    const features = await ownerFeatures(ctx.userId);
    const [next, ...more] = (await nextStepsFor([p], features, ctx.now)).get(p.id) ?? [];
    if (next) lines.push(`Next step: ${stepText(next)}`);
    for (const s of more.filter((x) => x.kind !== "all_good").slice(0, 2)) lines.push(`Also: ${stepText(s)}`);
  }
  // Where they work and where its deal stands; for someone who sends deals, what became of each (spec 0007 section 6).
  // On file at any level, like the company name itself.
  if (p.companyRef) {
    const { name, kind, dealStage } = p.companyRef;
    lines.push(`Company: ${[name, COMPANY_KIND_LABELS[kind], dealStage ? `deal stage ${DEAL_STAGE_LABELS[dealStage]}` : undefined].filter(Boolean).join(" · ")}`);
  }
  const sent = (await dealsFor([p.id])).sourced.get(p.id) ?? [];
  if (sent.length) {
    const named = sent.slice(0, MAX_DEALS_SENT).map((d) => `${d.company} (${DEAL_STAGE_LABELS[d.stage]})`);
    if (sent.length > named.length) named.push(`and ${sent.length - named.length} more`);
    lines.push(`Deals they sent you, latest move first: ${named.join(", ")}`);
  }
  lines.push(...(await askLines(p.id, p.companyRef?.id ?? null, ctx.now)));
  if (p.email || p.phone) lines.push([p.email, p.phone].filter(Boolean).join(" · "));
  if (p.tags.length) lines.push(`Tags: ${p.tags.join(", ")}`);
  if (p.howWeMet) lines.push(`How we met: ${p.howWeMet}`);
  if (p.dealSourceQuality) lines.push(`Deal-source quality: ${p.dealSourceQuality}`);
  if (p.introsGiven || p.introsReceived) lines.push(`Intros: ${p.introsGiven} given, ${p.introsReceived} received`);
  if (p.notes) lines.push(`Notes: ${p.notes.slice(0, 600)}`);
  if (facts.length) lines.push("Known facts:", ...facts.map((f) => `- ${f.fact} (noted ${localDate(f.createdAt, ctx.tz)})`));
  const open = p.timeline.flatMap((i) => i.followUps).filter((f) => !f.completedAt);
  if (open.length) {
    lines.push(
      "Open follow-ups:",
      ...open.map((f) => `- [${shortId(f.id)}] ${f.description}${f.dueAt ? ` (due ${localDate(f.dueAt, ctx.tz)})` : ""}`),
    );
  }
  const rems = p.reminders.filter((r) => !r.completedAt);
  if (rems.length) lines.push("Reminders:", ...rems.map((r) => `- [${shortId(r.id)}] ${r.reason} (${localDate(r.dueAt, ctx.tz)})`));
  if (p.timeline.length) {
    lines.push(
      "Recent timeline:",
      ...p.timeline.slice(0, 8).map((i) => {
        const other = i.introducedPersonName ?? i.viaPersonName;
        const extra = i.byOwner && other ? ` (the owner introduced them to ${other})` : i.introducedPersonName ? ` (introduced to ${i.introducedPersonName})` : i.viaPersonName ? ` (introduced by ${i.viaPersonName})` : "";
        const notes = i.notes ? ` — ${i.notes.slice(0, 160)}` : "";
        return `- ${localDate(i.occurredAt, ctx.tz)} ${i.type}: ${i.summary}${extra}${notes}`;
      }),
    );
    if (p.timeline.length > 8) lines.push(`(${p.timeline.length - 8} older interactions not shown)`);
  }
  return lines.join("\n");
}

export async function getPersonTool(a: Args<"get_person">, ctx: ToolContext): Promise<ToolOutcome> {
  const id = await resolvePerson(a.person_id, ctx);
  const text = await personDossier(id, ctx);
  return { ok: true, text, summary: `Read the dossier for ${text.split(" [")[0].replace(/ \(goes by .*\)$/, "")}` };
}

function capped<T>(items: T[], render: (x: T) => string, max = MAX_DUE_ITEMS): string {
  const lines = items.slice(0, max).map(render);
  if (items.length > max) lines.push(`…and ${items.length - max} more`);
  return lines.join("\n");
}

export async function whatsDueTool(a: Args<"whats_due">, ctx: ToolContext): Promise<ToolOutcome> {
  const d = await getDashboard(a.role, ctx.now);
  // The same people, in the same order, as This week (HAC-3). An answer about one role lists everyone (spec 0005 §6).
  const { rows, steps, later, laterLabel, note } = await thisWeek(d, await ownerFeatures(ctx.userId), ctx.now, { fold: !a.role });
  const attentionLine = (p: PersonRow) => {
    const step = steps.get(p.id)?.[0];
    const next = specificTitle(step);
    // The learned note is what the log has taught about the two of them, as the row shows it on the web.
    return [`- ${personLine(p, ctx.tz)}`, next && `next: ${next}`, p.lastSummary && `last: ${p.lastSummary}`, step?.learnedNote].filter(Boolean).join(" · ");
  };
  const today = localDate(ctx.now, ctx.tz);
  const inScope = (date: Date | null) => a.scope !== "today" || !date || localDate(date, ctx.tz) <= today;
  const fus = d.followUps.filter((f) => inScope(f.dueAt));
  const rems = d.reminders.filter((r) => inScope(r.dueAt));
  const attention = [
    rows.length
      ? `Needs attention (${rows.length}, most urgent first):\n${capped(rows, attentionLine)}`
      : "Nobody needs attention right now.",
  ];
  if (laterLabel) {
    const named = later.slice(0, MAX_LATER_NAMES).map((p) => p.fullName);
    if (later.length > named.length) named.push(`and ${later.length - named.length} more`);
    attention.push(`${laterLabel}: ${named.join(", ")}.`);
    if (note) attention.push(note);
  }
  const lines = [attention.join("\n")];
  if (fus.length) {
    lines.push(
      `Open follow-ups:\n${capped(fus, (f) => `- [${shortId(f.id)}] ${f.description} → ${f.personName}${f.dueAt ? ` (due ${localDate(f.dueAt, ctx.tz)}${f.overdue ? ", overdue" : ""})` : ""}`)}`,
    );
  }
  if (rems.length) {
    lines.push(`Reminders:\n${capped(rems, (r) => `- [${shortId(r.id)}] ${r.reason} → ${r.personName} (${localDate(r.dueAt, ctx.tz)}${r.overdue ? ", overdue" : ""})`)}`);
  }
  const waiting = later.length ? `, ${later.length} can wait` : "";
  return { ok: true, text: lines.join("\n\n"), summary: `Checked what's due (${rows.length} need attention${waiting})` };
}

const RECALL_LIMIT = 20;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Search remembered facts, including older owner facts that no longer fit the context block. */
export async function recallTool(a: Args<"recall">, ctx: ToolContext): Promise<ToolOutcome> {
  const where: SQL[] = [eq(memoryFacts.userId, ctx.userId), isNull(memoryFacts.validTo)];
  let scope = "about the owner";
  if (a.person_id) {
    const personId = await resolvePerson(a.person_id, ctx);
    where.push(eq(memoryFacts.personId, personId));
    scope = "about that person";
  } else if (!a.query) {
    where.push(isNull(memoryFacts.personId));
  } else {
    scope = "anywhere";
  }
  const terms = (a.query ?? "").toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
  if (terms.length) where.push(or(...terms.map((t) => ilike(memoryFacts.fact, `%${escapeLike(t)}%`)))!);
  const rows = await getDb()
    .select({ fact: memoryFacts.fact, createdAt: memoryFacts.createdAt, personId: memoryFacts.personId, name: people.fullName })
    .from(memoryFacts)
    .leftJoin(people, eq(people.id, memoryFacts.personId))
    .where(and(...where))
    .orderBy(desc(memoryFacts.createdAt))
    .limit(RECALL_LIMIT + 1);
  if (rows.length === 0) {
    return { ok: true, text: `Nothing remembered ${scope}${a.query ? ` matching "${a.query}"` : ""}.`, summary: `Recalled facts: none` };
  }
  const shown = rows.slice(0, RECALL_LIMIT);
  const lines = shown.map(
    (r) => `- ${r.personId ? `${r.name} [${shortId(r.personId)}]: ` : "Owner: "}${r.fact} (noted ${localDate(r.createdAt, ctx.tz)})`,
  );
  const more = rows.length > RECALL_LIMIT ? `\n…and older facts not shown; recall again with a query to search them.` : "";
  return {
    ok: true,
    text: `Remembered facts, newest first:\n${lines.join("\n")}${more}`,
    summary: `Recalled ${shown.length}${more ? "+" : ""} fact${shown.length === 1 ? "" : "s"}`,
  };
}
