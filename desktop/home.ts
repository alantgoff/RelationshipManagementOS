import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** An error whose message is written for the owner and is shown as it is. */
export class Plain extends Error {}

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
}

export const defaultRoot = (): string =>
  process.env.RMOS_HOME || path.join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".local/share", "RelationshipOS");

export function openHome(root: string): Home {
  const at = (name: string) => path.join(root, name);
  const home = { root, data: at("data"), run: at("run"), key: at("key"), backups: at("backups"), logs: at("logs"), window: at("window"), movingIn: at("moving-in.json") };
  for (const dir of [root, home.backups, home.logs, home.window]) {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
  }
  return home;
}

const fromBackup = (key: string, aside: string) =>
  `Put the file back if you have a copy. If not, your backups hold ${key}: move ${aside} somewhere else, open this app again, and choose Restore from Backup in the File menu.`;

/** The encryption key, made once. Without it what is encrypted cannot be read again, so a lost one is said, never quietly replaced. */
export function openKey(home: Home): string {
  if (existsSync(home.key)) {
    const key = readFileSync(home.key, "utf8").trim();
    if (Buffer.from(key, "base64").length !== 32) throw new Plain(`The key that unlocks your messages is damaged: ${home.key}. ${fromBackup("a good one", `that file and ${home.data}`)}`);
    return key;
  }
  if (existsSync(home.data)) {
    throw new Plain(`Your records are here, but the key that unlocks your messages is missing: ${home.key}. ${fromBackup("it", home.data)}`);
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

const MAX_LOG = 5_000_000;

/** Starts a new log when the old one has grown, keeping one old one. */
export function logFile(home: Home, name: string): string {
  const file = path.join(home.logs, name);
  if (existsSync(file) && statSync(file).size > MAX_LOG) renameSync(file, `${file}.old`);
  return file;
}

export const logTo = (file: string) => (line: string) => appendFileSync(file, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
