import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { askCandidates, asks, companies, dealMoves, followUps, interactions, people, personTags, reminders, tags } from "@/db/schema";
import { requireUserId } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * One cell, quoted where it must be. Text a spreadsheet would run as a formula
 * (a company called "=cmd...", a note that starts "- raising $8M") is led by an
 * apostrophe, which says "text"; a phone number or an amount is left alone.
 * Import takes the apostrophe off again (`plainCell`).
 */
function csvCell(v: unknown): string {
  const raw = v == null ? "" : Array.isArray(v) ? v.join(";") : v instanceof Date ? v.toISOString() : String(v);
  const s = /^[=+\-@\t\r]/.test(raw) && !/^[+-]?[\d\s().-]+$/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csv = (lines: string[], filename: string) =>
  new NextResponse(lines.join("\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"` },
  });

/**
 * Everything the owner has entered, and only theirs: `format=json` (the
 * default) for all of it, `format=csv` for people, `format=companies-csv` for
 * companies and their deals.
 */
export async function GET(req: Request): Promise<Response> {
  const userId = await requireUserId();
  const db = getDb();
  const format = new URL(req.url).searchParams.get("format") ?? "json";

  const [ppl, tagRows, ptRows, ints, fus, rems, cos, askRows, candidateRows, moveRows] = await Promise.all([
    db.select().from(people).where(eq(people.userId, userId)),
    db.select().from(tags).where(eq(tags.userId, userId)),
    db.select({ personId: personTags.personId, name: tags.name }).from(personTags).innerJoin(tags, eq(tags.id, personTags.tagId)).where(eq(tags.userId, userId)),
    db.select().from(interactions).where(eq(interactions.userId, userId)),
    db.select().from(followUps).where(eq(followUps.userId, userId)),
    db.select().from(reminders).where(eq(reminders.userId, userId)),
    // Archived companies too: an export is a copy of the book, not of what the lists show.
    db.select().from(companies).where(eq(companies.userId, userId)).orderBy(asc(companies.name)),
    db.select().from(asks).where(eq(asks.userId, userId)).orderBy(asc(asks.openedAt)),
    db.select().from(askCandidates).where(eq(askCandidates.userId, userId)).orderBy(asc(askCandidates.createdAt)),
    db.select().from(dealMoves).where(eq(dealMoves.userId, userId)).orderBy(asc(dealMoves.at)),
  ]);
  const tagsByPerson = new Map<string, string[]>();
  for (const r of ptRows) tagsByPerson.set(r.personId, [...(tagsByPerson.get(r.personId) ?? []), r.name]);

  if (format === "csv") {
    const cols = ["fullName", "preferredName", "email", "phone", "company", "title", "location", "howWeMet", "roles", "tags", "cadenceDays", "lpStage", "dealSourceQuality", "notes"] as const;
    const lines = [cols.join(",")];
    for (const p of ppl) {
      lines.push(cols.map((c) => csvCell(c === "tags" ? tagsByPerson.get(p.id) ?? [] : p[c])).join(","));
    }
    return csv(lines, "people.csv");
  }

  if (format === "companies-csv") {
    // Who sent a deal is one of the owner's own people; a row reads by itself with their name.
    const names = new Map(ppl.map((p) => [p.id, p.fullName]));
    const cols = ["name", "kind", "website", "sector", "round", "location", "dealStage", "dealStageSince", "checkBackOn", "raisingUsd", "passReason", "sentBy", "archivedAt", "notes"];
    const lines = [cols.join(",")];
    for (const c of cos) {
      const sentBy = c.sourcePersonId ? names.get(c.sourcePersonId) : null;
      const row = [c.name, c.kind, c.domain, c.sector, c.round, c.location, c.dealStage, c.dealStageSince, c.revisitOn, c.raisingUsd, c.passReason, sentBy, c.archivedAt, c.notes];
      lines.push(row.map(csvCell).join(","));
    }
    return csv(lines, "companies.csv");
  }

  const body = {
    exportedAt: new Date().toISOString(),
    people: ppl.map((p) => ({ ...p, tags: tagsByPerson.get(p.id) ?? [] })),
    companies: cos,
    dealMoves: moveRows,
    asks: askRows.map((a) => ({ ...a, candidates: candidateRows.filter((c) => c.askId === a.id) })),
    tags: tagRows,
    interactions: ints,
    followUps: fus,
    reminders: rems,
  };
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="relationship-os.json"' },
  });
}
