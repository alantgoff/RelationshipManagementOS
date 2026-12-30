import { existsSync, readFileSync, rmSync } from "node:fs";
import postgres from "postgres";
import { applyMigrations, createDatabase, databaseExists, lastBackupAt, migrationsApplied, migrationsKnown, restoreBackup, settle, writeBackup, type Connect, type Place } from "./backup";
import { Plain, type Home } from "./home";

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
  await settle(connect, o);
  if (!(await databaseExists(connect, o.database))) {
    if (existsSync(o.home.movingIn)) await moveIn(connect, o);
    else await createDatabase(connect, o.database);
  }
  rmSync(o.home.movingIn, { force: true });
  const sql = connect(o.database);
  try {
    const applied = await migrationsApplied(sql);
    const known = migrationsKnown(o.migrations);
    if (applied > known) throw new Plain("Your records were last opened by a newer version of this app. Install that version again to open them.");
    if (applied === known) return;
    if (applied > 0) {
      o.say("Backing up before an update…");
      await writeBackup(sql, o.home.backups, "before update", o);
    }
    o.say("Getting your records ready…");
    await applyMigrations(sql, o.migrations);
  } finally {
    await sql.end();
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
      await earlier.end();
    }
    await restoreBackup(file, connect, o);
  } catch (err) {
    throw new Plain(
      `Your records from the earlier install could not be copied in (${(err as Error).message}). They are safe where they were. ` +
        `Check that the earlier database is running (in Terminal: brew services start postgresql@16), then open this app again. ` +
        `To start with an empty app instead, delete ${o.home.movingIn}.`,
      { cause: err },
    );
  }
}

export async function backUp(connect: Connect, o: RecordsOptions, reason: string): Promise<string> {
  const sql = connect(o.database);
  try {
    return await writeBackup(sql, o.home.backups, reason, o);
  } finally {
    await sql.end();
  }
}

export const backupDue = (home: Home, now = Date.now()): boolean => now - lastBackupAt(home.backups) > DAILY;
