import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { companies, people, type Company } from "@/db/schema";
import { DEAL_STAGE_LABELS } from "@/domain/enums";
import { createCompany, setDealSource, setDealStage, updateCompany } from "@/server/actions/companies";
import { UserError } from "@/server/user-error";
import { money, requireNotPast, resolvePerson, ToolUserError, type Args, type CompanyFields, type DealState, type ToolContext, type ToolOutcome } from "./tool-kit";

/**
 * Companies and their deals, by text or from a sentence (spec 0006 section 6).
 * Thin wrappers over the company actions, which hold the rules of spec 0007.
 * Companies are named, not numbered: a name is unique for each owner.
 */

export async function companyNamed(userId: string, name: string): Promise<Company | null> {
  const [row] = await getDb()
    .select()
    .from(companies)
    .where(and(eq(companies.userId, userId), sql`lower(${companies.name}) = lower(${name.trim()})`));
  return row ?? null;
}

/** A refusal written for the owner is one the model can act on too. */
async function refusable<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    if (err instanceof UserError) throw new ToolUserError(err.message);
    throw err;
  }
}

function assertNotArchived(c: Company): void {
  if (c.archivedAt) throw new ToolUserError(`${c.name} is archived. Restore it first, on its page in the app.`);
}

export async function saveCompanyTool(a: Args<"save_company">, ctx: ToolContext): Promise<ToolOutcome> {
  const said: CompanyFields = {
    ...(a.kind ? { kind: a.kind } : {}),
    ...(a.round ? { round: a.round } : {}),
    ...(a.sector ? { sector: a.sector } : {}),
    ...(a.raising_usd !== undefined ? { raisingUsd: a.raising_usd } : {}),
  };
  const facts = [a.kind, a.round?.replace("_", " "), a.sector, a.raising_usd !== undefined ? `raising ${money(a.raising_usd)}` : undefined].filter(Boolean).join(", ");
  const current = await companyNamed(ctx.userId, a.company);
  if (!current) {
    const { id } = await refusable(createCompany({ name: a.company, ...said }));
    const after: CompanyFields = { kind: said.kind ?? "other", round: said.round ?? null, sector: said.sector ?? null, raisingUsd: said.raisingUsd ?? null };
    return { ok: true, text: `Added the company ${a.company}${facts ? ` (${facts})` : ""}.`, summary: `Added the company ${a.company}`, undo: { kind: "delete_company", id, after } };
  }
  assertNotArchived(current);
  const fields = (Object.keys(said) as (keyof CompanyFields)[]).filter((f) => said[f] !== current[f]);
  if (!fields.length) return { ok: true, text: `${current.name} already says that; nothing changed.`, summary: `${current.name} already says that` };
  const pick = (from: CompanyFields): CompanyFields => Object.fromEntries(fields.map((f) => [f, from[f] ?? null]));
  const { name, kind, domain, sector, round, location, notes, raisingUsd, sourcePersonId } = current;
  await refusable(updateCompany(current.id, { name, kind, domain, sector, round, location, notes, raisingUsd, sourcePersonId, ...pick(said) }));
  return {
    ok: true,
    text: `Updated ${current.name}: ${facts}.`,
    summary: `Updated ${current.name} (${fields.join(", ")})`,
    undo: { kind: "restore_company", id: current.id, before: pick(current), after: pick(said) },
  };
}

export function dealState(c: Company): DealState {
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return {
    kind: c.kind,
    dealStage: c.dealStage,
    dealStageSince: iso(c.dealStageSince),
    revisitOn: c.revisitOn,
    revisitSetAt: iso(c.revisitSetAt),
    kindBeforeWon: c.kindBeforeWon,
    passReason: c.passReason,
    passToldAt: iso(c.passToldAt),
    sourcePersonId: c.sourcePersonId,
  };
}

export async function setDealStageTool(a: Args<"set_deal_stage">, ctx: ToolContext): Promise<ToolOutcome> {
  const current = await companyNamed(ctx.userId, a.company);
  if (!current) throw new ToolUserError(`The owner has no company called ${a.company}. Add it with save_company first.`);
  assertNotArchived(current);
  if (current.kind === "investor" || current.kind === "lp") {
    throw new ToolUserError(`${current.name} is on file as an ${current.kind === "lp" ? "LP" : "investor"}, not a company to invest in. Ask the owner before changing what it is.`);
  }
  if (a.revisit_on) requireNotPast(a.revisit_on, ctx, "Check back date");
  const sourceId = a.source_person_id ? await resolvePerson(a.source_person_id, ctx) : null;
  // An intro logged just before may have started this deal at New, for the same sender.
  const startedByIntro = a.from === "none" && current.dealStage === "new" && sourceId !== null && current.sourcePersonId === sourceId;
  if (a.from && a.from !== (current.dealStage ?? "none") && !startedByIntro) {
    const where = current.dealStage ? `is at ${DEAL_STAGE_LABELS[current.dealStage]} now` : "is not in the deal flow now";
    throw new ToolUserError(`${current.name} ${where}: it changed since you read this, so it was left where it is.`);
  }
  if (sourceId && current.sourcePersonId && current.sourcePersonId !== sourceId) {
    throw new ToolUserError(`Someone else is on file as who sent ${current.name}, so nothing was changed. That is changed on the company's page in the app.`);
  }

  if (sourceId && !current.sourcePersonId) await refusable(setDealSource(current.id, sourceId));
  const ends = a.stage === "passed" || a.stage === "lost";
  const moves = a.stage !== current.dealStage || (a.stage === "tracking" && a.revisit_on !== undefined && a.revisit_on !== current.revisitOn) || (ends && a.pass_reason !== undefined && a.pass_reason !== current.passReason);
  if (moves) {
    try {
      await refusable(setDealStage(current.id, a.stage, { from: current.dealStage, revisitOn: a.revisit_on, ...(ends ? { passReason: a.pass_reason } : {}) }));
    } catch (err) {
      // Both or neither: a sender recorded for a move that did not happen is taken back.
      if (sourceId && !current.sourcePersonId) await setDealSource(current.id, null);
      throw err;
    }
  }
  const updated = (await companyNamed(ctx.userId, current.name))!;
  const [sender] = sourceId ? await getDb().select({ name: people.fullName }).from(people).where(and(eq(people.id, sourceId), eq(people.userId, ctx.userId))) : [];
  const where = `${DEAL_STAGE_LABELS[updated.dealStage ?? a.stage]}${updated.revisitOn ? `, check back ${updated.revisitOn}` : ""}`;
  const by = sender && !current.sourcePersonId ? ` ${sender.name} is recorded as who sent it.` : "";
  const before = dealState(current);
  const after = dealState(updated);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  return {
    ok: true,
    text: changed ? `${current.name} is now at ${where}.${by}` : `${current.name} is already at ${where}; nothing changed.`,
    summary: changed ? `${current.name}: ${current.dealStage ? DEAL_STAGE_LABELS[current.dealStage] : "no deal"} → ${where}` : `${current.name} already at ${where}`,
    ...(changed ? { undo: { kind: "restore_deal", id: current.id, before, after } as const } : {}),
  };
}
