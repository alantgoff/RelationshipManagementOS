import { execFile } from "node:child_process";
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
/** Above any process number a computer hands out. */
const NO_PROCESS = "2147483647";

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

  constructor(
    private readonly bin: string,
    private readonly home: Home,
    private readonly log: string,
  ) {}

  /** A fixed plain locale: with none set, Postgres on macOS can refuse to start. */
  private async tool(name: string, ...args: string[]): Promise<void> {
    const env = { PATH: "/usr/bin:/bin", LC_ALL: "C" } as unknown as NodeJS.ProcessEnv;
    await run(path.join(this.bin, name), args, { env }).catch((err: Error & { stderr?: string }) => {
      throw new Error(`${name}: ${err.stderr?.trim() || err.message}`);
    });
  }

  /** The command that stops it, for the keeper (keeper.ts) to run if the app dies. */
  stopCommand(): string[] {
    return [path.join(this.bin, "pg_ctl"), "stop", "-w", "-s", "-m", "fast", "-D", this.home.data];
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
      await this.tool("initdb", "-D", partial, `--username=${DATABASE_USER}`, "--auth=trust", ...locale, "--no-instructions");
      renameSync(partial, data);
    }
    this.socketDir = socketFolder(this.home);
    writeFileSync(path.join(data, "postgresql.conf"), settings(this.socketDir));
    await this.tool("pg_ctl", "start", "-w", "-s", "-t", "120", "-D", data, "-l", this.log);
    await this.refreshSorting();
  }

  async stop(): Promise<void> {
    const pidFile = path.join(this.home.data, "postmaster.pid");
    if (existsSync(pidFile)) {
      const [, ...args] = this.stopCommand();
      await this.tool("pg_ctl", ...args).catch((err) => {
        // It may have been stopping already, and be gone by now.
        if (existsSync(pidFile)) throw err;
      });
    }
    if (this.socketDir) rmSync(this.socketDir, { recursive: true, force: true });
  }

  /** After the app was killed: stop a Postgres still holding the data folder, or free the folder from one that is long gone. */
  private async release(): Promise<void> {
    const pidFile = path.join(this.home.data, "postmaster.pid");
    if (!existsSync(pidFile)) return;
    const lock = readFileSync(pidFile, "utf8");
    const command = await run("/bin/ps", ["-ww", "-o", "command=", "-p", String(parseInt(lock, 10))]).then((r) => r.stdout, () => "");
    if (command.includes(this.home.data)) return this.stop();
    // The number may since have gone to another program, and Postgres would take that for itself and refuse to start.
    // The rest of the file stays: Postgres uses it to check that nothing else still has the data open.
    if (existsSync(pidFile)) writeFileSync(pidFile, lock.replace(/^\d+/, NO_PROCESS));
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
        await db.end();
      }
    } finally {
      await admin.end();
    }
  }
}
