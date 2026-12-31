import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { applyMigrations, createDatabase, databaseExists, lastBackupAt, migrationsApplied, migrationsKnown, nameFor, prune, restoreBackup, settle, writeBackup, type Connect, type Place } from "./backup";
import { close, Database } from "./database";
import { openHome, openKey, Plain, reason, tidy, type Home } from "./home";

const DAILY = 20 * 3_600_000;

export interface RecordsOptions extends Place {
  home: Home;
  /** This version of the app, noted in each backup. */
  app: string;
  key: string;
  /** Tells the owner what a longer wait is for. */
  say: (what: string) => void;
}

/** Makes the records ready to open: created or moved in the first time, and brought up to date with a backup first. */
export async function openRecords(connect: Connect, o: RecordsOptions): Promise<void> {
  // What a backup or a restore cut short left behind holds records, and the key.
  for (const name of readdirSync(o.home.backups)) if (name.endsWith(".backup.partial")) tidy(path.join(o.home.backups, name), o.log);
  tidy(o.home.restoring, o.log);
  await settle(connect, o);
  if (!(await databaseExists(connect, o.database))) {
    if (existsSync(o.home.movingIn)) await moveIn(connect, o);
    else await createDatabase(connect, o.database);
  }
  tidy(o.home.movingIn, o.log);
  const sql = connect(o.database);
  try {
    const applied = await migrationsApplied(sql);
    const known = migrationsKnown(o.migrations);
    if (applied > known) throw new Plain("Your records were last opened by a newer version of this app. Install that version again to open them.");
    if (applied === known) return;
    if (applied > 0) {
      o.say("Backing up before an update…");
      await writeBackup(sql, o.home.backups, "before update", o);
      prune(o.home.backups, o.log);
    }
    o.say("Getting your records ready…");
    await applyMigrations(sql, o.migrations);
  } finally {
    await close(sql);
  }
}

/** Copies the records of the earlier install in, once, leaving its database as it was. */
async function moveIn(connect: Connect, o: RecordsOptions): Promise<void> {
  o.say("Copying in your records from the earlier install…");
  try {
    const { database } = JSON.parse(readFileSync(o.home.movingIn, "utf8")) as { database: string };
    const earlier = postgres(database, { max: 1, connect_timeout: 15, onnotice: () => {} });
    let file: string;
    try {
      file = await writeBackup(earlier, o.home.backups, "from the earlier install", { app: o.app, key: null });
    } finally {
      await close(earlier);
    }
    await restoreBackup(file, connect, o);
  } catch (err) {
    throw new Plain(
      `Your records from the earlier install could not be copied in (${reason(err)}). They are safe where they were. ` +
        `Check that the earlier database is running (in Terminal: brew services start postgresql@16), then open this app again. ` +
        `To start with an empty app instead, delete ${o.home.movingIn}.`,
      { cause: err },
    );
  }
}

async function save(connect: Connect, o: RecordsOptions, why: string): Promise<string> {
  const sql = connect(o.database);
  try {
    return await writeBackup(sql, o.home.backups, why, o);
  } finally {
    await close(sql);
  }
}

export async function backUp(connect: Connect, o: RecordsOptions, why: string): Promise<string> {
  const file = await save(connect, o, why);
  prune(o.home.backups, o.log);
  return file;
}

/** What is there now could not be backed up, so a restore has not touched it. */
export class NotSaved extends Error {}

/** Goes back to a backup, after making one of what is there now. */
export async function restore(file: string, connect: Connect, o: RecordsOptions): Promise<void> {
  await save(connect, o, "before restore").catch((err) => {
    throw new NotSaved(reason(err), { cause: err });
  });
  await restoreBackup(file, connect, o);
  prune(o.home.backups, o.log, file); // Not before: the file can be the oldest of them.
}

/** The records and their key. A key still on its way in belongs to the records it came with. */
const PARTS = ["key", "key.incoming", "data"];
/** Notes which parts were in the owner's folder and which in `restoring`, before any of them moves. */
const noteOf = (home: Home) => path.join(home.restoring, "changing.json");
/** The data goes last, so once that has moved everything has. */
const halfway = (home: Home) => existsSync(noteOf(home)) && existsSync(path.join(home.restoring, "data"));

/** Puts the records in `restoring` where the owner's are, and those in the folder `aside`, each with its key: all of it, or nothing. */
export function changePlaces(home: Home, aside: string): void {
  const there = (folder: string) => PARTS.filter((part) => existsSync(path.join(folder, part)));
  mkdirSync(aside, { mode: 0o700 });
  writeFileSync(noteOf(home), JSON.stringify({ aside, had: there(home.root), brought: there(home.restoring) }), { flush: true });
  try {
    for (const part of PARTS) {
      if (existsSync(path.join(home.root, part))) renameSync(path.join(home.root, part), path.join(aside, part));
      if (existsSync(path.join(home.restoring, part))) renameSync(path.join(home.restoring, part), path.join(home.root, part));
    }
  } catch (err) {
    putBack(home);
    throw err;
  }
}

/** Takes back a change of places cut short, by an error or by the computer stopping, so that what was there opens as it was. */
export function putBack(home: Home): void {
  if (!halfway(home)) return;
  const { aside, had, brought } = JSON.parse(readFileSync(noteOf(home), "utf8")) as { aside: string; had: string[]; brought: string[] };
  const move = (part: string, from: string, to: string) => existsSync(path.join(from, part)) && !existsSync(path.join(to, part)) && renameSync(path.join(from, part), path.join(to, part));
  for (const part of PARTS) {
    if (brought.includes(part)) move(part, home.root, home.restoring);
    if (had.includes(part)) move(part, aside, home.root);
  }
  rmSync(noteOf(home));
  try {
    rmdirSync(aside);
  } catch {
    // Never by force: only an empty folder may go.
  }
}

/**
 * For records too damaged to open or to back up: fills a new database from a
 * backup, and only when that has worked puts it in the old one's place. The old
 * one is kept as it is, in the folder this returns. Neither may be running.
 */
export async function startOver(file: string, bin: string, o: RecordsOptions): Promise<string> {
  const { home } = o;
  putBack(home);
  rmSync(home.restoring, { recursive: true, force: true });
  try {
    const fresh = openHome(home.restoring);
    openKey(fresh);
    const database = new Database(bin, fresh, path.join(home.logs, "database.log"));
    try {
      await database.start();
      await restoreBackup(file, database.connect, { ...o, keyFile: fresh.key });
    } finally {
      await database.stop();
    }
    const aside = path.join(home.root, nameFor(new Date(), "set aside"));
    changePlaces(home, aside);
    return aside;
  } finally {
    if (!halfway(home)) tidy(home.restoring, o.log); // Or the next start puts back what could not be put back here.
  }
}

export const backupDue = (home: Home, now = Date.now()): boolean => now - lastBackupAt(home.backups) > DAILY;
