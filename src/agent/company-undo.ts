import { and, count, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { asks, companies, people } from "@/db/schema";
import { forgetDealStage } from "@/server/company-helpers";
import { revalidateApp } from "@/server/revalidate";
import { dealState } from "./company-tools";
import type { CompanyFields, DealState, UndoOp } from "./tool-kit";

/**
 * Takes back what the company tools wrote (spec 0006 section 6): a company they
 * added goes only while nothing hangs off it, and one that was there gets back
 * each value that still stands as they left it, the stage's clock included.
 */

type CompanyOp = Extract<UndoOp, { kind: "delete_company" | "restore_company" | "restore_deal" }>;
const FIELDS = ["kind", "round", "sector", "raisingUsd"] as const satisfies readonly (keyof CompanyFields)[];
const date = (iso: string | null) => (iso ? new Date(iso) : null);

export async function undoCompany(op: CompanyOp, userId: string): Promise<string | null> {
  const paths = ["/deals", "/companies", "/portfolio", `/companies/${op.id}`];
  const owned = and(eq(companies.id, op.id), eq(companies.userId, userId));
  const note = await getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(companies).where(owned).for("update");
    if (!row) return op.kind === "delete_company" ? null : "it no longer exists";

    if (op.kind === "delete_company") {
      const [[there], [asked]] = await Promise.all([
        tx.select({ n: count() }).from(people).where(and(eq(people.userId, userId), eq(people.companyId, op.id))),
        tx.select({ n: count() }).from(asks).where(and(eq(asks.userId, userId), eq(asks.companyId, op.id))),
      ]);
      const touched = FIELDS.some((f) => row[f] !== (op.after[f] ?? null)) || row.dealStage || row.sourcePersonId || row.notes || row.domain || row.location;
      if (Number(there.n) + Number(asked.n) > 0 || touched) return `kept ${row.name}, since something has been added to it`;
      await tx.delete(companies).where(owned);
      return null;
    }

    if (op.kind === "restore_company") {
      const fields = (Object.keys(op.before) as (keyof CompanyFields)[]).filter((f) => row[f] === (op.after[f] ?? null));
      const skipped = Object.keys(op.before).length - fields.length;
      if (fields.length) await tx.update(companies).set({ ...Object.fromEntries(fields.map((f) => [f, op.before[f] ?? null])), updatedAt: new Date() }).where(owned);
      return skipped ? `left part of ${row.name} alone because it changed since` : null;
    }

    const now = dealState(row);
    const sender = now.sourcePersonId === op.after.sourcePersonId ? { sourcePersonId: op.before.sourcePersonId } : {};
    // A deal is one thing: its stage, day and reason go back together or not at all.
    const same = (Object.keys(op.after) as (keyof DealState)[]).every((k) => k === "sourcePersonId" || k === "passToldAt" || now[k] === op.after[k]);
    if (!same) return `left ${row.name}'s deal alone because it changed since`;
    const { dealStageSince, revisitSetAt, passToldAt, ...rest } = op.before;
    await tx
      .update(companies)
      .set({ ...rest, sourcePersonId: now.sourcePersonId, ...sender, dealStageSince: date(dealStageSince), revisitSetAt: date(revisitSetAt), passToldAt: date(passToldAt), updatedAt: new Date() })
      .where(owned);
    if (op.after.dealStageSince && op.after.dealStageSince !== dealStageSince) await forgetDealStage(tx, userId, op.id, new Date(op.after.dealStageSince));
    return null;
  });
  revalidateApp(paths);
  return note;
}
