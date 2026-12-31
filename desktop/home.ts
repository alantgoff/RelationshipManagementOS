import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** An error whose message is written for the owner and is shown as it is. */
export class Plain extends Error {}

/** What went wrong, in one line. Beneath a failed query is what the database said, which is the part that helps. */
export const reason = (err: unknown): string =>
  !(err instanceof Error) ? String(err) : err.cause instanceof Error && !(err instanceof Plain) ? reason(err.cause) : err.message.trim();

/** The same for the log, with where it happened. */
export const trace = (err: unknown): string => (err instanceof Error ? `${err.stack ?? err.message}${err.cause ? `\nBecause: ${trace(err.cause)}` : ""}` : String(err));

/** Everything the owner has, in one folder only they can read. Installing, updating and uninstalling leave it alone. */
export interface Home {
  root: string;
  /** Postgres's own files. */
  data: string;
  /** Its private socket. */
  run: string;
  /** Encrypts messages and the model key inside the database. */
  key: string;
  backups: string;
  logs: string;
  /** Window size, sort orders and the like. */
  window: string;
  /** Left by the installer when an earlier install's records are to be copied in (scripts/mac-app.sh). */
  movingIn: string;
  /** Where a new database is filled from a backup when the one there cannot be used (records.ts). */
  restoring: string;
}

export const defaultRoot = (): string =>
  process.env.RMOS_HOME || path.join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".local/share", "RelationshipOS");

export function openHome(root: string): Home {
  const at = (name: string) => path.join(root, name);
  const home = { root, data: at("data"), run: at("run"), key: at("key"), backups: at("backups"), logs: at("logs"), window: at("window"), movingIn: at("moving-in.json"), restoring: at("restoring") };
  for (const dir of [root, home.backups, home.logs, home.window]) {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
  }
  return home;
}

const fromBackup = "Put the file back if you have a copy. If not, choose Restore from Backup: your backups hold a good one.";

/** The encryption key, made once. Without it what is encrypted cannot be read again, so a lost one is said, never quietly replaced. */
export function openKey(home: Home): string {
  if (existsSync(home.key)) {
    const key = readFileSync(home.key, "utf8").trim();
    if (Buffer.from(key, "base64").length !== 32) throw new Plain(`The key that unlocks your messages is damaged: ${home.key}. ${fromBackup}`);
    return key;
  }
  if (existsSync(home.data)) {
    throw new Plain(`Your records are here, but the key that unlocks your messages is missing: ${home.key}. ${fromBackup}`);
  }
  const key = randomBytes(32).toString("base64");
  writePrivate(home.key, key);
  return key;
}

/** Written whole or not at all, and readable only by the owner. */
export function writePrivate(file: string, text: string): void {
  writeFileSync(`${file}.partial`, `${text}\n`, { mode: 0o600, flush: true });
  renameSync(`${file}.partial`, file);
}

/** Clears away something no longer needed. One that will not go (the owner locked it) only takes up room, and must not fail the work it follows. */
export function tidy(file: string, log: (line: string) => void): void {
  try {
    rmSync(file, { recursive: true, force: true });
  } catch (err) {
    log(`${file} was not cleared away: ${reason(err)}`);
  }
}

const MAX_LOG = 5_000_000;

/** Starts a new log when the old one has grown, keeping one old one. */
export function logFile(home: Home, name: string): string {
  const file = path.join(home.logs, name);
  if (existsSync(file) && statSync(file).size > MAX_LOG) renameSync(file, `${file}.old`);
  return file;
}

/** Never fails: it is called where something has already gone wrong, and a full disk must not stop the app from quitting. */
export const logTo = (file: string) => (line: string) => {
  try {
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {
    // Nowhere left to say so.
  }
};
