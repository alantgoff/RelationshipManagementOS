import { cpSync, createReadStream, createWriteStream, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { finished, pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Sql, TransactionSql } from "postgres";
import { close } from "./database";
import { Plain, reason, tidy, writePrivate } from "./home";

/**
 * A backup is one gzip file: a line of JSON saying what is in it, then each
 * table's rows as Postgres writes them out (COPY text, one line a row). Tables
 * are found in the database rather than listed here, so new ones are included.
 */
export const EXTENSION = "backup";
const FORMAT = 1;
const KEEP = 30;

export type Connect = (database: string) => Sql;

export interface Header {
  format: number;
  app: string;
  createdAt: string;
  /** How many migrations the database had. */
  migrations: number;
  /** The key that unlocks its encrypted columns, so the backup opens on another Mac. Null from an install that had none. */
  key: string | null;
  tables: { name: string; columns: string[]; rows: number }[];
  /** Counters that have been used. The app has none today; one added later must not start again at 1. */
  sequences: { name: string; value: string }[];
}

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const columnList = (t: { name: string; columns: string[] }) => `public.${q(t.name)} (${t.columns.map(q).join()})`;
const countRows = async (sql: Sql | TransactionSql, table: string) => Number((await sql.unsafe(`select count(*) as n from public.${q(table)}`))[0].n);

/** How many migrations the database has had. */
export async function migrationsApplied(sql: Sql | TransactionSql): Promise<number> {
  const [{ found }] = await sql`select to_regclass('drizzle.__drizzle_migrations') is not null as found`;
  return found ? Number((await sql`select count(*) as n from drizzle.__drizzle_migrations`)[0].n) : 0;
}

const journalFile = (folder: string) => path.join(folder, "meta", "_journal.json");
export const migrationsKnown = (folder: string): number => JSON.parse(readFileSync(journalFile(folder), "utf8")).entries.length;

/** Applies the migrations in `folder`, or only its first `count`. */
export async function applyMigrations(sql: Sql, folder: string, count = Infinity): Promise<void> {
  if (count >= migrationsKnown(folder)) return migrate(drizzle(sql), { migrationsFolder: folder });
  const partial = mkdtempSync(path.join(tmpdir(), "rmos-migrations-"));
  try {
    cpSync(folder, partial, { recursive: true });
    const journal = JSON.parse(readFileSync(journalFile(folder), "utf8"));
    writeFileSync(journalFile(partial), JSON.stringify({ ...journal, entries: journal.entries.slice(0, count) }));
    await migrate(drizzle(sql), { migrationsFolder: partial });
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}

async function describe(tx: TransactionSql, info: { app: string; key: string | null }): Promise<Header> {
  // A generated column is left out: Postgres works it out again and refuses to be told.
  const found = await tx<{ name: string; columns: string[] }[]>`
    select c.relname as name, array_agg(a.attname::text order by a.attnum) as columns
    from pg_class c join pg_attribute a on a.attrelid = c.oid
    where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
    group by c.relname order by c.relname`;
  const tables: Header["tables"] = [];
  for (const { name, columns } of found) tables.push({ name, columns, rows: await countRows(tx, name) });
  const sequences = await tx<{ name: string; value: string }[]>`
    select sequencename as name, last_value::text as value from pg_sequences where schemaname = 'public' and last_value is not null`;
  return { format: FORMAT, ...info, createdAt: new Date().toISOString(), migrations: await migrationsApplied(tx), tables, sequences: [...sequences] };
}

async function* copyOut(tx: TransactionSql, table: Header["tables"][number]): AsyncGenerator<Buffer> {
  const rows = await tx.unsafe(`copy ${columnList(table)} to stdout`).readable();
  try {
    yield* rows.iterator({ destroyOnReturn: false });
  } finally {
    // When a table ends while its rows are still being taken, postgres-js leaves the connection paused for good. This wakes it.
    rows._read(0);
    // A backup that fails partway (a full disk) still takes the rest: until then the connection can do nothing else, not even close.
    await finished(rows.resume()).catch(() => {});
  }
}

const two = (n: number) => String(n).padStart(2, "0");

/** "2026-12-30 14.05.33 before restore": when, by the clock on the wall, and why. */
export const nameFor = (at: Date, reason: string): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())} ${reason}`;

/** Backups, newest first. By the file's own time: names follow the clock, which changes with travel. */
const backups = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(`.${EXTENSION}`))
    .map((name) => ({ file: path.join(dir, name), at: statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at);

/** When the last backup was made, in milliseconds; 0 when there is none. */
export const lastBackupAt = (dir: string): number => backups(dir)[0]?.at ?? 0;

/**
 * Lets go of the oldest beyond 30 of each kind, so that many of one (an update
 * tried again and again) never push out the others. `keep` stays whatever its
 * age, and so does a file the owner named.
 */
export function prune(dir: string, log: (line: string) => void, keep?: string): void {
  const seen: Record<string, number> = {};
  for (const { file } of backups(dir)) {
    const kind = path.basename(file).replace(/^[\d-]{10} [\d.]{8} /, "");
    seen[kind] = (seen[kind] ?? 0) + 1;
    if (seen[kind] > KEEP && file !== keep) tidy(file, log);
  }
}

/** Writes one backup, all of it as of one moment. */
export async function writeBackup(sql: Sql, dir: string, reason: string, info: { app: string; key: string | null }): Promise<string> {
  const file = path.join(dir, `${nameFor(new Date(), reason)}.${EXTENSION}`);
  const partial = `${file}.partial`;
  try {
    await sql.begin("isolation level repeatable read read only", async (tx) => {
      const header = await describe(tx, info);
      async function* content() {
        yield `${JSON.stringify(header)}\n`;
        for (const table of header.tables) yield* copyOut(tx, table);
      }
      await pipeline(content, createGzip(), createWriteStream(partial, { mode: 0o600, flush: true }));
    });
    // Named last, so a backup cut short never looks like a good one.
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  return file;
}

const DAMAGED = "This file is damaged, or is not a Relationship OS backup.";

/** Hands out a stream line by line, in pieces as they come. */
class Lines {
  private rest: Buffer = Buffer.alloc(0);
  constructor(private readonly chunks: AsyncIterator<Buffer>) {}

  async *take(count: number): AsyncGenerator<Buffer> {
    while (count > 0) {
      let end = 0;
      for (let at; count > 0 && (at = this.rest.indexOf(10, end)) >= 0; count--) end = at + 1;
      if (count > 0) end = this.rest.length;
      if (end) yield this.rest.subarray(0, end);
      this.rest = this.rest.subarray(end);
      if (count > 0 && (await this.atEnd())) throw new Plain(DAMAGED);
    }
  }

  /** Reads on when everything so far has been handed out. Reaching the end is also what checks the file's checksum. */
  async atEnd(): Promise<boolean> {
    if (this.rest.length) return false;
    const next = await this.chunks.next();
    if (!next.done) this.rest = next.value;
    return Boolean(next.done);
  }
}

async function readBackup<T>(file: string, read: (header: Header, lines: Lines) => Promise<T>): Promise<T> {
  const packed = createReadStream(file);
  const content = createGunzip();
  packed.on("error", (err) => content.destroy(err));
  packed.pipe(content);
  try {
    const lines = new Lines(content[Symbol.asyncIterator]());
    let first = "";
    for await (const piece of lines.take(1)) first += piece.toString("latin1");
    const header = JSON.parse(Buffer.from(first, "latin1").toString("utf8")) as Header;
    if (typeof header.format !== "number" || !Array.isArray(header.tables)) throw new Plain(DAMAGED);
    return await read(header, lines);
  } catch (err) {
    if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code?.startsWith("Z_")) throw new Plain(DAMAGED, { cause: err });
    throw err;
  } finally {
    packed.destroy();
    content.destroy();
  }
}

/** What a backup says about itself, refusing one this version of the app could not restore. */
export async function readHeader(file: string, migrations: string): Promise<Header> {
  const header = await readBackup(file, async (h) => h);
  if (header.format > FORMAT || header.migrations > migrationsKnown(migrations)) {
    throw new Plain("This backup was made by a newer version of the app. Update the app first, then restore it.");
  }
  return header;
}

const exists = async (sql: Sql | TransactionSql, database: string) => (await sql`select 1 from pg_database where datname = ${database}`).length > 0;
const incoming = (database: string) => `${database}_incoming`;
const previous = (database: string) => `${database}_previous`;

export async function createDatabase(connect: Connect, database: string): Promise<void> {
  const admin = connect("postgres");
  try {
    await admin`create database ${admin(database)}`;
  } finally {
    await close(admin);
  }
}

export async function databaseExists(connect: Connect, database: string): Promise<boolean> {
  const admin = connect("postgres");
  try {
    return await exists(admin, database);
  } finally {
    await close(admin);
  }
}

/** Copies a table's rows in and returns how many there are. */
async function copyIn(tx: TransactionSql, table: Header["tables"][number], rows: AsyncIterable<Buffer>): Promise<number> {
  const into = await tx.unsafe(`copy ${columnList(table)} from stdin`).writable();
  // When the database turns the rows down after the last of them, postgres-js says nothing and the stream never ends.
  // So wait only until all is sent; the count that follows waits for the copy, and fails if the copy did.
  const finish = into._final;
  const sent = new Promise<void>((resolve) => {
    into._final = (done) => {
      finish.call(into, done);
      resolve();
    };
  });
  const copied = pipeline(rows, into);
  copied.catch(() => {});
  await Promise.race([copied, sent]);
  return countRows(tx, table.name).catch((err) => {
    throw new Error(`the rows of "${table.name}" could not be put back`, { cause: err });
  });
}

/** Fills an empty database that has the backup's own version of the tables. */
async function load(sql: Sql, header: Header, lines: Lines): Promise<void> {
  await sql.begin(async (tx) => {
    // People point at companies and companies at people, so no order of tables satisfies the links between them:
    // they come off, the rows go in, and putting them back checks every one.
    const links = await tx<{ table: string; name: string; rule: string }[]>`
      select conrelid::regclass::text as table, conname as name, pg_get_constraintdef(oid) as rule
      from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace`;
    for (const l of links) await tx.unsafe(`alter table ${l.table} drop constraint ${q(l.name)}`);
    // A migration may have put rows in; the backup has its own copy of them.
    if (header.tables.length) await tx.unsafe(`truncate ${header.tables.map((t) => `public.${q(t.name)}`).join()}`);
    for (const table of header.tables) {
      const rows = await copyIn(tx, table, lines.take(table.rows));
      if (rows !== table.rows) throw new Error(`${table.name}: ${rows} rows of ${table.rows} came back`);
    }
    if (!(await lines.atEnd())) throw new Plain(DAMAGED);
    for (const s of header.sequences) await tx`select setval(${`public.${q(s.name)}`}::text::regclass, ${s.value}::bigint)`;
    for (const l of links) await tx.unsafe(`alter table ${l.table} add constraint ${q(l.name)} ${l.rule}`);
  });
}

export interface Place {
  /** The live database's name. */
  database: string;
  keyFile: string;
  /** The folder of migrations this version of the app has. */
  migrations: string;
  log: (line: string) => void;
}

/**
 * Puts a backup in the live database's place: into a new database, brought up
 * to date there, and swapped in only when all of it has worked. Nothing may be
 * using the live one. Whatever fails, the live records stay as they are.
 */
export async function restoreBackup(file: string, connect: Connect, to: Place): Promise<void> {
  const { key } = await readHeader(file, to.migrations);
  await settle(connect, to);
  try {
    await createDatabase(connect, incoming(to.database));
    const sql = connect(incoming(to.database));
    try {
      await readBackup(file, async (header, lines) => {
        await applyMigrations(sql, to.migrations, header.migrations);
        await load(sql, header, lines);
      });
      await applyMigrations(sql, to.migrations);
    } finally {
      await close(sql);
    }
    if (key) writePrivate(`${to.keyFile}.incoming`, key);
    await swapIn(connect, to.database);
  } catch (err) {
    await settle(connect, to).catch(() => {}); // The next start tries again; what went wrong first is what matters.
    throw err;
  }
  // The backup is the live one from here on, so nothing after this makes it a failure: the next start finishes what is left.
  await settle(connect, to).catch((err) => to.log(`The restore is not quite finished: ${reason(err)}`));
}

/** Ends the app's connections to a database: one in use cannot be renamed or dropped, and a server just stopped may not have let go yet. */
const disconnect = (sql: Sql | TransactionSql, database: string) =>
  sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${database} and usename = current_user`;

async function swapIn(connect: Connect, database: string): Promise<void> {
  const admin = connect("postgres");
  try {
    await admin.begin(async (tx) => {
      await disconnect(tx, database);
      if (await exists(tx, database)) await tx`alter database ${tx(database)} rename to ${tx(previous(database))}`;
      await tx`alter database ${tx(incoming(database))} rename to ${tx(database)}`;
    });
  } finally {
    await close(admin);
  }
}

/**
 * Finishes a restore, or clears away one that did not get as far as the swap.
 * A new key is only ever written beside a filled incoming database, so with
 * that gone the swap has happened and the key follows it. Run at every start
 * too, in case the computer stopped halfway.
 */
export async function settle(connect: Connect, to: Place): Promise<void> {
  const admin = connect("postgres");
  try {
    const key = `${to.keyFile}.incoming`;
    if (existsSync(key)) {
      if (await exists(admin, incoming(to.database))) rmSync(key);
      else renameSync(key, to.keyFile);
    }
    for (const name of [incoming(to.database), previous(to.database)]) {
      try {
        await disconnect(admin, name);
        await admin`drop database if exists ${admin(name)}`;
      } catch (err) {
        // It only takes up room, and a full disk is one reason it could not go. The next start tries again.
        to.log(`${name} was not cleared away: ${reason(err)}`);
      }
    }
  } finally {
    await close(admin);
  }
}
