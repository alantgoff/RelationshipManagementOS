import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import type { Home } from "./home";

const run = promisify(execFile);

export const DATABASE = "relationship_os";
export const DATABASE_USER = "owner";
const PORT = 5432;
/** The version the app carries; its data folder can only be opened by the same one. */
const MAJOR = "16";
/** A socket's whole path has to fit in 104 bytes on macOS, the ending zero included. */
const MAX_SOCKET_PATH = 103;
/** A fixed plain locale: with none set, Postgres on macOS can refuse to start. */
const ENV = { PATH: "/usr/bin:/bin", LC_ALL: "C" } as unknown as NodeJS.ProcessEnv;
/**
 * Starts the database, then waits beside it for as long as the app runs. When
 * the app goes without quitting (it crashed, or was forced to quit) its end of
 * the pipe closes, and this stops the database it left running.
 */
const KEEPER = `
"$1" start -w -s -t 120 -D "$2" -l "$3" || exit 1
trap "" PIPE
echo started
read -r quit
exec "$1" stop -w -s -m fast -D "$2"`;
/** Above any process number a computer hands out. */
const NO_PROCESS = "2147483647";

/** Closes a connection. With no limit, postgres-js waits for good on one whose database has gone away, as it can on a full disk. */
export const close = (sql: postgres.Sql) => sql.end({ timeout: 2 });

const socketFits = (dir: string) => Buffer.byteLength(path.join(dir, `.s.PGSQL.${PORT}`)) <= MAX_SOCKET_PATH;

/** The socket's folder: beside the data, or a private temporary one when that path is too long for a socket. */
export function socketFolder(home: Home): string {
  rmSync(home.run, { recursive: true, force: true });
  if (!socketFits(home.run)) return mkdtempSync(path.join(tmpdir(), "rmos-"));
  mkdirSync(home.run, { mode: 0o700 });
  return home.run;
}

/** No network port at all: only this user can reach the socket. Written afresh at each start, so an update can change it. */
export const settings = (socketDir: string): string =>
  [
    "listen_addresses = ''",
    `unix_socket_directories = '"${socketDir.replaceAll("'", "''")}"'`,
    "unix_socket_permissions = 0700",
    // The app's two pools ask for 30 at most (src/db/client.ts); backups and restores need a few more.
    "max_connections = 50",
    "timezone = 'UTC'",
    "log_checkpoints = off",
    "",
  ].join("\n");

/** The app's own Postgres, started and stopped with it. */
export class Database {
  private socketDir = "";
  private keeper: ChildProcess | null = null;

  constructor(
    private readonly bin: string,
    private readonly home: Home,
    private readonly log: string,
  ) {}

  private async tool(name: string, ...args: string[]): Promise<void> {
    await run(path.join(this.bin, name), args, { env: ENV }).catch((err: Error & { stderr?: string }) => {
      throw new Error(`${name}: ${err.stderr?.trim() || err.message}`);
    });
  }

  private async launch(): Promise<void> {
    // In a session of its own, so that whatever ends the app's other processes with it leaves this one to do its work.
    const keeper = spawn("/bin/sh", ["-c", KEEPER, "sh", path.join(this.bin, "pg_ctl"), this.home.data, this.log], { env: ENV, detached: true });
    this.keeper = keeper;
    let said = "";
    keeper.stderr.on("data", (text) => (said += text));
    await new Promise<void>((started, failed) => {
      keeper.stdout.once("data", () => started());
      keeper.once("error", failed);
      keeper.once("close", () => failed(new Error(said.trim() || "pg_ctl did not start it")));
    });
  }

  /** What postgres-js needs to find it, here and in the app's server (which has no host in its DATABASE_URL). */
  env(): Record<string, string> {
    return { DATABASE_URL: `postgres:///${DATABASE}`, PGHOST: this.socketDir, PGPORT: String(PORT), PGUSER: DATABASE_USER };
  }

  connect = (database: string): postgres.Sql =>
    postgres({ host: this.socketDir, port: PORT, user: DATABASE_USER, database, max: 1, onnotice: () => {} });

  async start(): Promise<void> {
    const { data } = this.home;
    if (existsSync(data)) {
      const version = readFileSync(path.join(data, "PG_VERSION"), "utf8").trim();
      if (version !== MAJOR) throw new Error(`the data folder was made by Postgres ${version}, and this app carries ${MAJOR}`);
      await this.release();
    } else {
      // Made under another name first, so a first launch cut short is simply done again.
      const partial = `${data}.partial`;
      rmSync(partial, { recursive: true, force: true });
      const locale = ["--encoding=UTF8", "--locale=C", "--locale-provider=icu", "--icu-locale=en-US"];
      await this.tool("initdb", "-D", partial, `--username=${DATABASE_USER}`, "--auth=trust", ...locale, "--data-checksums", "--no-instructions");
      renameSync(partial, data);
    }
    this.socketDir = socketFolder(this.home);
    writeFileSync(path.join(data, "postgresql.conf"), settings(this.socketDir));
    await this.launch();
    await this.refreshSorting();
  }

  async stop(): Promise<void> {
    if (await this.running()) {
      await this.tool("pg_ctl", "stop", "-w", "-s", "-m", "fast", "-D", this.home.data).catch(async (err) => {
        // It may have been stopping already, and be gone by now.
        if (await this.running()) throw err;
      });
    }
    this.keeper?.kill();
    if (this.socketDir) rmSync(this.socketDir, { recursive: true, force: true });
  }

  /** Postgres's note of its process number. It stays behind after a power cut, when that number can go to another program. */
  private get pidFile(): string {
    return path.join(this.home.data, "postmaster.pid");
  }

  /** Whether the process in that note is this folder's Postgres: nothing else may ever be told to stop. */
  private async running(): Promise<boolean> {
    if (!existsSync(this.pidFile)) return false;
    const pid = parseInt(readFileSync(this.pidFile, "utf8"), 10);
    const command = await run("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)]).then((r) => r.stdout, () => "");
    return command.includes(this.home.data);
  }

  /** After the app was killed: stop a Postgres still holding the data folder, or free the folder from one that is long gone. */
  private async release(): Promise<void> {
    if (await this.running()) return this.stop();
    // Postgres would take whatever has the number now for itself and refuse to start.
    // The rest of the file stays: Postgres uses it to check that nothing else still has the data open.
    if (existsSync(this.pidFile)) writeFileSync(this.pidFile, readFileSync(this.pidFile, "utf8").replace(/^\d+/, NO_PROCESS));
  }

  /** An app update can bring newer sorting rules; indexes on text built by the old ones are rebuilt. */
  private async refreshSorting(): Promise<void> {
    const admin = this.connect("postgres");
    try {
      const stale = await admin<{ name: string }[]>`
        select datname as name from pg_database
        where datallowconn and datcollversion is distinct from pg_database_collation_actual_version(oid)`;
      for (const { name } of stale) {
        const db = this.connect(name);
        await db`reindex database ${db(name)}`;
        await db`alter database ${db(name)} refresh collation version`;
        await close(db);
      }
    } finally {
      await close(admin);
    }
  }
}
