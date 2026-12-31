import { randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import postgres, { type Sql } from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, databaseExists, migrationsApplied, migrationsKnown, nameFor, prune, restoreBackup, settle, writeBackup, type Header } from "../../desktop/backup";
import { close } from "../../desktop/database";
import { openHome, openKey, writePrivate, type Home } from "../../desktop/home";
import { NotSaved, openRecords, restore } from "../../desktop/records";
import { decrypt, encrypt } from "@/lib/crypto";

/** The Mac app's backups and restores, on databases of their own beside the test one. */

const DATABASE = `rmos_desk_t${process.pid}`;
const EARLIER = `${DATABASE}_earlier`;
const MIGRATIONS = path.resolve("src/db/migrations");
const OWNER = "owner";

const urlOf = (database: string) => {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://rmos:rmos@localhost:5432/rmos_test");
  url.pathname = `/${database}`;
  return url.href;
};
const connect = (database: string) => postgres(urlOf(database), { max: 1, onnotice: () => {} });

async function on<T>(database: string, run: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = connect(database);
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

const drop = () =>
  on("postgres", async (sql) => {
    for (const name of [DATABASE, `${DATABASE}_incoming`, `${DATABASE}_previous`, EARLIER]) {
      if (await databaseExists(connect, name)) await sql`alter database ${sql(name)} is_template false`;
      await sql`drop database if exists ${sql(name)}`;
    }
  });

const create = (database: string, migrations: string, count?: number) =>
  on("postgres", (sql) => sql`create database ${sql(database)}`).then(() => on(database, (sql) => applyMigrations(sql, migrations, count)));

/** Every row of every table, as text. */
const everything = (sql: Sql) =>
  sql<{ name: string }[]>`select relname as name from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace order by 1`.then(async (tables) => {
    const all: Record<string, string[]> = {};
    for (const { name } of tables) all[name] = (await sql`select t::text as row from ${sql(name)} t order by 1`).map((r) => r.row);
    return all;
  });

let dir: string;
let home: Home;
let logged: string[];
const place = (migrations = MIGRATIONS) => ({ database: DATABASE, keyFile: home.key, migrations, log: (line: string) => void logged.push(line) });
const options = (migrations = MIGRATIONS) => ({ ...place(migrations), home, app: "1.0.0", key: openKey(home), say: () => {} });
const backUp = (reason = "by hand", key: string | null = openKey(home)) => on(DATABASE, (sql) => writeBackup(sql, home.backups, reason, { app: "1.0.0", key }));
const names = async (database = DATABASE) => on(database, async (sql) => (await sql`select full_name from people order by 1`).map((r) => r.full_name));
const addPerson = (sql: Sql, name: string) => sql`insert into people (user_id, full_name) values (${OWNER}, ${name}) returning id`.then((r) => r[0].id as string);

/** A copy of the migrations with one more: what a later version of the app would have. */
function laterMigrations(statements: string[]): string {
  const folder = path.join(dir, "migrations");
  cpSync(MIGRATIONS, folder, { recursive: true });
  const file = path.join(folder, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(file, "utf8"));
  journal.entries.push({ idx: journal.entries.length, version: "7", when: journal.entries.at(-1).when + 1, tag: "9999_later", breakpoints: true });
  writeFileSync(file, JSON.stringify(journal));
  writeFileSync(path.join(folder, "9999_later.sql"), statements.join("--> statement-breakpoint\n"));
  return folder;
}

beforeEach(async () => {
  await drop();
  dir = mkdtempSync(path.join(tmpdir(), "rmos desk "));
  home = openHome(path.join(dir, "RelationshipOS"));
  logged = [];
});

afterEach(async () => {
  vi.useRealTimers();
  await drop();
  rmSync(dir, { recursive: true, force: true });
});

describe("backup and restore", () => {
  it("puts every row back as it was, whatever kind of table it is in", async () => {
    const migrations = laterMigrations([
      `create type "mood" as enum('warm', 'a "cold" one');`,
      `create table "Odd ""names""" (id integer generated always as identity primary key, serial_no serial, "a, b" text not null, doubled integer generated always as (id * 2) stored, mood mood, gone text, bytes bytea, parts jsonb, parent integer references "Odd ""names"""(id));`,
      `alter table "Odd ""names""" drop column gone;`,
      `insert into "Odd ""names""" ("a, b") values ('put here by the migration');`,
    ]);
    await create(DATABASE, migrations);
    const awkward = 'tab\there\nnew line\r\\N \\. "quotes" back\\slash, émile 🙂';
    const before = await on(DATABASE, async (sql) => {
      // A person points at a company, and that company at the person who sent it.
      const sam = await addPerson(sql, awkward);
      const [{ id: company }] = await sql`insert into companies (user_id, name, source_person_id) values (${OWNER}, 'Ramp', ${sam}) returning id`;
      await sql`update people set company_id = ${company} where id = ${sam}`;
      await sql`insert into channel_messages (user_id, provider, provider_message_id, direction, body_enc) values (${OWNER}, 'sendblue', 'm1', 'in', ${encrypt("Coffee with Priya")})`;
      for (let i = 0; i < 3; i++) await sql`insert into "Odd ""names""" ("a, b", mood, bytes, parts, parent) values (${awkward}, 'a "cold" one', ${Buffer.from([0, 10, 92, 255])}, ${sql.json({ a: [awkward, null] })}, 1)`;
      return everything(sql);
    });
    const file = await backUp();
    expect(statSync(file).mode & 0o777).toBe(0o600);

    await on(DATABASE, async (sql) => {
      await sql`delete from companies`;
      await sql`update people set full_name = 'Someone else'`;
      await addPerson(sql, "New");
      await sql`truncate "Odd ""names"""`;
    });
    await restoreBackup(file, connect, place(migrations));

    await on(DATABASE, async (sql) => {
      expect(await everything(sql)).toEqual(before);
      const [message] = await sql`select body_enc from channel_messages`;
      expect(decrypt(message.body_enc)).toBe("Coffee with Priya");
      // Counters carry on, links are still enforced, and nothing is left over.
      const [next] = await sql`insert into "Odd ""names""" ("a, b") values ('next') returning id, serial_no, doubled`;
      expect(next).toEqual({ id: 5, serial_no: 5, doubled: 10 });
      await expect(sql`update people set company_id = gen_random_uuid()`).rejects.toThrow(/foreign key/);
    });
    for (const name of ["_incoming", "_previous"]) expect(await databaseExists(connect, DATABASE + name)).toBe(false);
  });

  it("brings its key with it, for records that arrive from another Mac", async () => {
    await create(DATABASE, MIGRATIONS);
    const theirs = Buffer.alloc(32, 3).toString("base64");
    const file = await backUp("by hand", theirs);
    const mine = openKey(home);
    expect(mine).not.toBe(theirs);
    await restoreBackup(file, connect, place());
    expect(openKey(home)).toBe(theirs);
    expect(statSync(home.key).mode & 0o777).toBe(0o600);
  });

  it("handles more than fits in one piece", async () => {
    await create(DATABASE, MIGRATIONS);
    const long = randomBytes(3_000_000).toString("base64");
    await on(DATABASE, async (sql) => {
      await sql`insert into people (user_id, full_name, notes) values (${OWNER}, 'Priya', ${long})`;
      await sql`insert into people (user_id, full_name) select ${OWNER}, 'Person ' || n from generate_series(1, 20000) n`;
    });
    const before = await on(DATABASE, everything);
    const file = await backUp();
    await on(DATABASE, (sql) => sql`truncate people cascade`);
    await restoreBackup(file, connect, place());
    expect(await on(DATABASE, everything)).toEqual(before);
  });

  it("brings a backup from an older version up to date", async () => {
    const known = migrationsKnown(MIGRATIONS);
    // Before 0009 a cadence had no date of its own; that migration dates the ones already there.
    await create(DATABASE, MIGRATIONS, 9);
    await on(DATABASE, (sql) => sql`insert into people (user_id, full_name, cadence_days) values (${OWNER}, 'Priya', 30)`);
    const file = await backUp();
    await on(DATABASE, (sql) => applyMigrations(sql, MIGRATIONS));
    await restoreBackup(file, connect, place());
    await on(DATABASE, async (sql) => {
      expect(await migrationsApplied(sql)).toBe(known);
      const [priya] = await sql`select full_name, cadence_set_at from people`;
      expect(priya.full_name).toBe("Priya");
      expect(priya.cadence_set_at).toBeInstanceOf(Date);
    });
  });

  it("keeps the newest thirty of each kind, and whatever the owner named", () => {
    for (let day = 1; day <= 32; day++) for (const why of ["daily", "before update"]) emptyBackup(day, why);
    for (const name of ["2025-01-01-120000.dump", "Before the big clean-up.backup"]) {
      writeFileSync(path.join(home.backups, name), "");
      utimesSync(path.join(home.backups, name), 0, 0);
    }
    prune(home.backups, (line) => logged.push(line), path.join(home.backups, dayName(1, "daily")));
    const left = readdirSync(home.backups);
    expect(left).toHaveLength(63);
    expect(left).toEqual(expect.arrayContaining(["2025-01-01-120000.dump", "Before the big clean-up.backup", dayName(1, "daily"), dayName(3, "daily"), dayName(3, "before update")]));
  });

  it("goes back to the oldest of a full month of backups, and only then lets it go", async () => {
    await create(DATABASE, MIGRATIONS);
    await on(DATABASE, (sql) => addPerson(sql, "Priya"));
    const oldest = path.join(home.backups, dayName(1, "before restore"));
    renameSync(await backUp("before restore"), oldest);
    utimesSync(oldest, 1, 1);
    for (let day = 2; day <= 30; day++) emptyBackup(day, "before restore");
    await on(DATABASE, (sql) => sql`delete from people`);
    await restore(oldest, connect, options());
    expect(await names()).toEqual(["Priya"]);
    expect(existsSync(oldest)).toBe(true);
  });
});

const dayName = (day: number, why: string) => `${nameFor(new Date(2026, 0, day, 9), why)}.backup`;
function emptyBackup(day: number, why: string): void {
  const file = path.join(home.backups, dayName(day, why));
  writeFileSync(file, "");
  utimesSync(file, day, day);
}

describe("when the disk is full", () => {
  /** The next backup goes to a device that is always full. */
  function fillDisk(reason: string): void {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 2, 9) });
    symlinkSync("/dev/full", path.join(home.backups, `${dayName(2, reason)}.partial`));
  }

  it.skipIf(!existsSync("/dev/full"))("a backup says so and lets go of the database, and a restore changes nothing", async () => {
    await create(DATABASE, MIGRATIONS);
    // Far more than fits in the pipes between the database and the file, so it fails with rows still on their way.
    await on(DATABASE, (sql) => sql`insert into people (user_id, full_name, notes) select ${OWNER}, 'Person ' || n, repeat(md5(n::text), 100) from generate_series(1, 5000) n`);
    fillDisk("by hand");
    const sql = connect(DATABASE);
    await expect(writeBackup(sql, home.backups, "by hand", { app: "1.0.0", key: null })).rejects.toThrow(/ENOSPC/);
    expect(Number((await sql`select count(*) as n from people`)[0].n)).toBe(5000);
    await sql.end();
    vi.useRealTimers();

    const good = await backUp();
    const before = await on(DATABASE, everything);
    fillDisk("before restore");
    const failure = await restore(good, connect, options()).catch((err) => err);
    expect(failure).toBeInstanceOf(NotSaved);
    expect(failure.message).toMatch(/ENOSPC/);
    expect(await on(DATABASE, everything)).toEqual(before);
    expect(readdirSync(home.backups)).toEqual([path.basename(good)]);
  });

  it("a connection to a database that has gone away for good can still be closed", async () => {
    // Reached through a door of our own, which can be shut.
    const url = new URL(urlOf("postgres"));
    const { hostname, port } = url;
    const passing: net.Socket[] = [];
    const door = net.createServer((from) => {
      const to = net.connect(Number(port || 5432), hostname);
      from.pipe(to).pipe(from);
      passing.push(from.on("error", () => {}), to.on("error", () => {}));
    });
    await new Promise<void>((open) => door.listen(0, "127.0.0.1", open));
    url.host = `127.0.0.1:${(door.address() as net.AddressInfo).port}`;
    const sql = postgres(url.href, { max: 1, onnotice: () => {} });
    await sql`select 1`;
    const asleep = expect(sql`select pg_sleep(1)`).rejects.toThrow(/CONNECTION_CLOSED/);
    setTimeout(() => (door.close(), passing.forEach((s) => s.destroy())), 200);
    await asleep;
    await expect(sql`select 1`).rejects.toThrow(/ECONNREFUSED/);
    await close(sql);
  }, 10_000);
});

describe("a restore that cannot work leaves everything as it was", () => {
  /** The backup's own words, changed by hand. */
  function altered(file: string, change: (header: Header, rows: string) => [Header, string]): string {
    const text = gunzipSync(readFileSync(file)).toString();
    const end = text.indexOf("\n");
    const [header, rows] = change(JSON.parse(text.slice(0, end)), text.slice(end + 1));
    const to = path.join(dir, "altered.backup");
    writeFileSync(to, gzipSync(`${JSON.stringify(header)}\n${rows}`));
    return to;
  }

  const cases: [string, RegExp, (good: string) => string][] = [
    ["cut short", /damaged/, (good) => (copyFileSync(good, path.join(dir, "short.backup")), truncateSync(path.join(dir, "short.backup"), statSync(good).size - 40), path.join(dir, "short.backup"))],
    ["not a backup", /damaged, or is not/, () => (writeFileSync(path.join(dir, "notes.txt"), "hello"), path.join(dir, "notes.txt"))],
    ["another gzip file", /damaged, or is not/, () => (writeFileSync(path.join(dir, "notes.gz"), gzipSync("hello\n")), path.join(dir, "notes.gz"))],
    ["missing rows", /damaged/, (good) => altered(good, (h, rows) => [h, rows.slice(0, rows.indexOf("\n") + 1)])],
    ["with rows to spare", /damaged/, (good) => altered(good, (h, rows) => [h, `${rows}more\n`])],
    ["pointing at a person who is not in it", /foreign key/, (good) => altered(good, (h, rows) => [h, rows.replace(/[0-9a-f-]{36}(\t[^\t]+\tMet for coffee)/, "00000000-0000-4000-8000-000000000000$1")])],
    ["with a row twice", /rows of "people" could not be put back/, (good) => altered(good, (h, rows) => [{ ...h, tables: h.tables.map((t) => (t.name === "people" ? { ...t, rows: t.rows + 1 } : t)) }, rows.replace(/^.*\tPriya\t.*\n/m, "$&$&")])],
    ["with a value of the wrong kind", /rows of "people" could not be put back|invalid input syntax/, (good) => altered(good, (h, rows) => [h, rows.replace(/^\S+(\t.*\tPriya\t)/m, "not-an-id$1")])],
    ["from a newer version of the app", /newer version/, (good) => altered(good, (h, rows) => [{ ...h, migrations: h.migrations + 1 }, rows])],
    ["in a newer format", /newer version/, (good) => altered(good, (h, rows) => [{ ...h, format: 2 }, rows])],
  ];

  it.each(cases)("%s", async (_what, message, make) => {
    await create(DATABASE, MIGRATIONS);
    await on(DATABASE, async (sql) => {
      const priya = await addPerson(sql, "Priya");
      const sam = await addPerson(sql, "Sam");
      for (const id of [priya, sam]) await sql`insert into reminders (user_id, person_id, reason, due_at) values (${OWNER}, ${id}, 'Met for coffee', '2026-01-02')`;
    });
    const key = openKey(home);
    const bad = make(await backUp("by hand", Buffer.alloc(32, 3).toString("base64")));
    await on(DATABASE, (sql) => addPerson(sql, "Since then"));
    const before = await on(DATABASE, everything);
    await expect(restoreBackup(bad, connect, place())).rejects.toThrow(message);
    expect(await on(DATABASE, everything)).toEqual(before);
    expect(openKey(home)).toBe(key);
    expect(existsSync(`${home.key}.incoming`)).toBe(false);
    expect(await databaseExists(connect, `${DATABASE}_incoming`)).toBe(false);
  });
});

describe("a restore the computer stopped halfway", () => {
  const theirs = Buffer.alloc(32, 3).toString("base64");

  it("is finished at the next start when the records had been swapped", async () => {
    await create(DATABASE, MIGRATIONS);
    await create(`${DATABASE}_previous`, MIGRATIONS);
    openKey(home);
    writePrivate(`${home.key}.incoming`, theirs);
    await settle(connect, place());
    expect(openKey(home)).toBe(theirs);
    expect(await databaseExists(connect, `${DATABASE}_previous`)).toBe(false);
  });

  it("is cleared away when they had not", async () => {
    await create(DATABASE, MIGRATIONS);
    await create(`${DATABASE}_incoming`, MIGRATIONS);
    const mine = openKey(home);
    writePrivate(`${home.key}.incoming`, theirs);
    await settle(connect, place());
    expect(openKey(home)).toBe(mine);
    expect(await databaseExists(connect, `${DATABASE}_incoming`)).toBe(false);
  });

  it("is done once the records are swapped, even when the old ones cannot be cleared away yet", async () => {
    await create(DATABASE, MIGRATIONS);
    await on(DATABASE, (sql) => addPerson(sql, "Priya"));
    const file = await backUp("by hand", theirs);
    await on(DATABASE, (sql) => addPerson(sql, "Since then"));
    // Postgres refuses to drop a template, as it does when it has no room to do it.
    await on("postgres", (sql) => sql`alter database ${sql(DATABASE)} is_template true`);
    await restoreBackup(file, connect, place());
    expect(await names()).toEqual(["Priya"]);
    expect(openKey(home)).toBe(theirs);
    expect(logged).toEqual([expect.stringContaining(`${DATABASE}_previous was not cleared away`)]);

    // The next start opens all the same, and another restore that finds it there changes nothing.
    await openRecords(connect, options());
    await on(DATABASE, (sql) => addPerson(sql, "Sam"));
    await expect(restoreBackup(await backUp(), connect, place())).rejects.toThrow(/already exists/);
    expect(await names()).toEqual(["Priya", "Sam"]);
    expect(openKey(home)).toBe(theirs);

    await on("postgres", (sql) => sql`alter database ${sql(`${DATABASE}_previous`)} is_template false`);
    await openRecords(connect, options());
    expect(await databaseExists(connect, `${DATABASE}_previous`)).toBe(false);
  });
});

describe("opening the records", () => {
  it("makes a new database once, and backs up before bringing one up to date", async () => {
    await openRecords(connect, options());
    await on(DATABASE, (sql) => addPerson(sql, "Priya"));
    await openRecords(connect, options());
    expect(readdirSync(home.backups)).toEqual([]);

    const later = laterMigrations([`alter table people add column favourite_tea text default 'mint';`]);
    await openRecords(connect, options(later));
    expect(readdirSync(home.backups)).toEqual([expect.stringMatching(/ before update\.backup$/)]);
    expect(await on(DATABASE, (sql) => sql`select full_name, favourite_tea from people`.then((r) => [...r]))).toEqual([{ full_name: "Priya", favourite_tea: "mint" }]);

    await expect(openRecords(connect, options())).rejects.toThrow(/newer version/);
  });

  it("clears away what a backup or a restore cut short left behind", async () => {
    writeFileSync(path.join(home.backups, `${dayName(1, "daily")}.partial`), "records and the key");
    mkdirSync(home.restoring);
    await openRecords(connect, options());
    expect(readdirSync(home.backups)).toEqual([]);
    expect(existsSync(home.restoring)).toBe(false);
  });

  it("copies the earlier install's records in once, and leaves its database as it was", async () => {
    await create(EARLIER, MIGRATIONS, 12);
    await on(EARLIER, (sql) => addPerson(sql, "Priya"));
    const before = await on(EARLIER, everything);
    writeFileSync(home.movingIn, JSON.stringify({ database: urlOf(EARLIER) }));
    const key = openKey(home);
    await openRecords(connect, options());
    expect(await names()).toEqual(["Priya"]);
    expect(await on(DATABASE, migrationsApplied)).toBe(migrationsKnown(MIGRATIONS));
    expect(await on(EARLIER, everything)).toEqual(before);
    expect(await on(EARLIER, migrationsApplied)).toBe(12);
    expect(openKey(home)).toBe(key);
    expect(existsSync(home.movingIn)).toBe(false);

    // A note left later never replaces records the app has.
    writeFileSync(home.movingIn, JSON.stringify({ database: urlOf(EARLIER) }));
    await on(DATABASE, (sql) => addPerson(sql, "Sam"));
    await openRecords(connect, options());
    expect(await names()).toEqual(["Priya", "Sam"]);
  });

  it("does not open empty when the earlier records could not be copied", async () => {
    writeFileSync(home.movingIn, JSON.stringify({ database: urlOf(EARLIER) }));
    await expect(openRecords(connect, options())).rejects.toThrow(/could not be copied in .*does not exist.*safe where they were/);
    expect(existsSync(home.movingIn)).toBe(true);
    expect(await databaseExists(connect, DATABASE)).toBe(false);
  });
});
