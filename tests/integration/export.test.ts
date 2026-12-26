import { eq } from "drizzle-orm";
import Papa from "papaparse";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/export/route";
import { getDb } from "@/db/client";
import { mapRows, suggestMapping } from "@/domain/csv";
import { companies } from "@/db/schema";
import { archiveCompany, createCompany, setDealStage } from "@/server/actions/companies";
import { createPerson } from "@/server/actions/people";
import { updateSettings } from "@/server/actions/settings";
import { actAs, daysAgo, resetDb, teardownDb } from "./helpers";

/**
 * Export (spec 0001 FR-20, review finding 24): "everything you have entered"
 * includes every company and its deal, in the JSON and as a CSV of their own,
 * and never anything of another owner's.
 */

const OWNER = "export-user";
const OTHER = "export-other";
const NOTES = 'She said "call me back",\r\nthen sent the deck.\nStrong team; pricey round';
const SINCE = daysAgo(12);

const get = (format?: string) => GET(new Request(`http://localhost/api/export${format ? `?format=${format}` : ""}`));

/** The owner's book: a lost deal with everything filled in, a company to check back on, an archived one and an LP's firm. */
async function book() {
  const paul = await createPerson({ fullName: "Paul Reyes", company: "Riverbend Angels", roles: ["deal_source"] });
  const kestrel = await createCompany({
    name: "Kestrel, Inc.",
    kind: "startup",
    domain: "kestrel.example",
    sector: "Fintech, payments",
    round: "series_a",
    location: "Lisbon",
    notes: NOTES,
    raisingUsd: 12_000_000,
    sourcePersonId: paul.id,
  });
  await setDealStage(kestrel.id, "lost", { passReason: "They took a term sheet elsewhere" });
  await getDb().update(companies).set({ dealStageSince: SINCE }).where(eq(companies.id, kestrel.id));
  const mossgrid = await createCompany({ name: "Mossgrid", kind: "startup" });
  await setDealStage(mossgrid.id, "tracking", { revisitOn: "2027-03-01" });
  const old = await createCompany({ name: "Old Harbor", kind: "other" });
  await archiveCompany(old.id);
  await createPerson({ fullName: "Greta Lindqvist", company: "Lindqvist Family Office", roles: ["prospective_lp"] });
  return { paul: paul.id, kestrel: kestrel.id };
}

/** Another owner's book, which must never show in the first owner's export. */
async function someoneElses() {
  actAs(OTHER);
  const sender = await createPerson({ fullName: "Their Scout", roles: ["deal_source"] });
  const secret = await createCompany({ name: "Their Secret Co", kind: "startup", notes: "Their private note", sourcePersonId: sender.id });
  await setDealStage(secret.id, "passed", { passReason: "Their private reason" });
  actAs(OWNER);
}

beforeEach(async () => {
  actAs(OWNER);
  await resetDb();
  await updateSettings({ timezone: "UTC", defaultCadences: {} });
});
afterAll(teardownDb);

describe("the JSON export", () => {
  it("holds every company of the owner's, archived ones included, with everything they entered about it and its deal", async () => {
    const { paul, kestrel } = await book();
    await someoneElses();

    const res = await get();
    expect(res.headers.get("content-type")).toBe("application/json");
    const text = await res.text();
    const body = JSON.parse(text) as { people: { id: string; fullName: string }[]; companies: Record<string, unknown>[] };

    expect(body.companies.map((c) => c.name)).toEqual(["Kestrel, Inc.", "Lindqvist Family Office", "Mossgrid", "Old Harbor", "Riverbend Angels"]);
    expect(body.companies[0]).toMatchObject({
      id: kestrel,
      name: "Kestrel, Inc.",
      kind: "startup",
      domain: "kestrel.example",
      sector: "Fintech, payments",
      round: "series_a",
      location: "Lisbon",
      notes: NOTES,
      dealStage: "lost",
      dealStageSince: SINCE.toISOString(),
      revisitOn: null,
      raisingUsd: 12_000_000,
      passReason: "They took a term sheet elsewhere",
      sourcePersonId: paul,
      archivedAt: null,
    });
    // Who sent it is a person in the same file.
    expect(body.people.find((p) => p.id === paul)?.fullName).toBe("Paul Reyes");
    expect(body.companies[1]).toMatchObject({ name: "Lindqvist Family Office", kind: "lp", dealStage: null });
    expect(body.companies[2]).toMatchObject({ name: "Mossgrid", dealStage: "tracking", revisitOn: "2027-03-01" });
    expect(body.companies[3].archivedAt).not.toBeNull();
    // A person's companyId now points at a company in the file.
    const ids = new Set(body.companies.map((c) => c.id));
    for (const p of body.people as unknown as { companyId: string | null }[]) if (p.companyId) expect(ids.has(p.companyId)).toBe(true);

    expect(text).not.toContain("Their");
    expect(body.companies.every((c) => c.userId === OWNER)).toBe(true);
  });
});

describe("the companies CSV", () => {
  it("has one row per company with its deal, who sent it by name, and cells that survive commas, quotes and line breaks", async () => {
    await book();
    await someoneElses();

    const res = await get("companies-csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="companies.csv"');
    const text = await res.text();

    expect(text.split("\n")[0]).toBe("name,kind,website,sector,round,location,dealStage,dealStageSince,checkBackOn,raisingUsd,passReason,sentBy,archivedAt,notes");
    // Escaped as CSV asks: a cell with a comma, a quote or a line break is quoted, and its quotes doubled.
    expect(text).toContain('\n"Kestrel, Inc.",startup,kestrel.example,"Fintech, payments",series_a,Lisbon,lost,');
    expect(text).toContain(',"She said ""call me back"",\r\nthen sent the deck.\nStrong team; pricey round"');

    // Read back by a CSV parser, every cell is what the owner typed.
    const parsed = Papa.parse<Record<string, string>>(text, { header: true, newline: "\n" });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data.map((r) => r.name)).toEqual(["Kestrel, Inc.", "Lindqvist Family Office", "Mossgrid", "Old Harbor", "Riverbend Angels"]);
    expect(parsed.data[0]).toEqual({
      name: "Kestrel, Inc.",
      kind: "startup",
      website: "kestrel.example",
      sector: "Fintech, payments",
      round: "series_a",
      location: "Lisbon",
      dealStage: "lost",
      dealStageSince: SINCE.toISOString(),
      checkBackOn: "",
      raisingUsd: "12000000",
      passReason: "They took a term sheet elsewhere",
      sentBy: "Paul Reyes",
      archivedAt: "",
      notes: NOTES,
    });
    expect(parsed.data[2]).toMatchObject({ name: "Mossgrid", dealStage: "tracking", checkBackOn: "2027-03-01", sentBy: "" });
    expect(parsed.data[3].archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    expect(text).not.toContain("Their");
  });

  it("an owner with no companies gets the header alone, and never another owner's rows", async () => {
    await someoneElses();
    const text = await (await get("companies-csv")).text();
    expect(text).toBe("name,kind,website,sector,round,location,dealStage,dealStageSince,checkBackOn,raisingUsd,passReason,sentBy,archivedAt,notes");
  });
});

describe("the people CSV", () => {
  it("is as it was, and quotes a cell with a bare carriage return", async () => {
    await createPerson({ fullName: "Priya Shah", company: "Halcyon", roles: ["founder"], notes: "Line one\rLine two" });
    const res = await get("csv");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="people.csv"');
    const text = await res.text();
    expect(text.split("\n")[0]).toBe("fullName,preferredName,email,phone,company,title,location,howWeMet,roles,tags,cadenceDays,lpStage,dealSourceQuality,notes");
    expect(text).toContain(',"Line one\rLine two"');
    const parsed = Papa.parse<Record<string, string>>(text, { header: true, newline: "\n" });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data).toHaveLength(1);
    expect(parsed.data[0]).toMatchObject({ fullName: "Priya Shah", company: "Halcyon", roles: "founder", notes: "Line one\rLine two" });
  });

  it("no cell runs as a formula in a spreadsheet, and the file imports back as it was typed", async () => {
    const typed = { fullName: '=HYPERLINK("http://x.example","Paul")', phone: "+1 (305) 555-0142", company: "@home", location: "+AI campus", notes: "- raising $8M", howWeMet: "It's a 'quoted' line" };
    await createPerson({ ...typed, roles: ["deal_source"] });
    const rows = Papa.parse<Record<string, string>>(await (await get("csv")).text(), { header: true, newline: "\n" }).data;
    expect(rows[0]).toMatchObject({ fullName: `'${typed.fullName}`, phone: typed.phone, company: "'@home", location: "'+AI campus", notes: "'- raising $8M", howWeMet: typed.howWeMet });
    expect(mapRows(rows, suggestMapping(Object.keys(rows[0]))).people[0]).toMatchObject(typed);
    const cos = Papa.parse<Record<string, string>>(await (await get("companies-csv")).text(), { header: true, newline: "\n" }).data;
    expect(cos.map((c) => c.name)).toEqual(["'@home"]);
  });
});
