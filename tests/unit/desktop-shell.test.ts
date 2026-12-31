import { execFileSync, spawn } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nameFor, prune } from "../../desktop/backup";
import { briefToShow } from "../../desktop/brief";
import { Database, settings, socketFolder } from "../../desktop/database";
import { logFile, logTo, openHome, openKey, Plain, reason, trace } from "../../desktop/home";
import { backupDue, changePlaces, putBack } from "../../desktop/records";
import { AppServer, freePort, serverEnv } from "../../desktop/server";
import { opensOutside, placeOn, sameOrigin } from "../../desktop/window";

/** The Mac app's own logic, away from its window (spec 0010 section 2). */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "rmos-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (file: string) => statSync(file).mode & 0o777;

/** Runs something while one of Node's file functions does as told. */
function withFile<K extends "renameSync" | "rmSync">(name: K, does: (real: (typeof fs)[K]) => (typeof fs)[K], run: () => void): void {
  const real = fs[name];
  const spy = vi.spyOn(fs, name).mockImplementation(does(real) as never);
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    spy.mockRestore();
    syncBuiltinESMExports();
  }
}

describe("the owner's folder", () => {
  it("is readable only by them, also when it was there before", () => {
    mkdirSync(path.join(dir, "RelationshipOS/backups"), { recursive: true, mode: 0o755 });
    const home = openHome(path.join(dir, "RelationshipOS"));
    for (const folder of [home.root, home.backups, home.logs]) expect(mode(folder)).toBe(0o700);
  });

  it("makes the key once and keeps it", () => {
    const home = openHome(dir);
    const key = openKey(home);
    expect(Buffer.from(key, "base64")).toHaveLength(32);
    expect(mode(home.key)).toBe(0o600);
    expect(openKey(home)).toBe(key);
  });

  it("says so when the records are there and the key is not, and makes no new one", () => {
    const home = openHome(dir);
    mkdirSync(home.data);
    expect(() => openKey(home)).toThrow(/key that unlocks your messages is missing/);
    expect(existsSync(home.key)).toBe(false);
  });

  it("refuses a damaged key rather than writing with it", () => {
    const home = openHome(dir);
    writeFileSync(home.key, "half a k");
    expect(() => openKey(home)).toThrow(/damaged/);
    expect(readFileSync(home.key, "utf8")).toBe("half a k");
  });

  it("starts a new log when one has grown, keeping the last", () => {
    const home = openHome(dir);
    writeFileSync(path.join(home.logs, "app.log"), "x".repeat(5_000_001));
    expect(existsSync(logFile(home, "app.log"))).toBe(false);
    expect(existsSync(path.join(home.logs, "app.log.old"))).toBe(true);
  });

  it("carries on when the log cannot be written", () => {
    expect(() => logTo(path.join(dir, "no such folder/app.log"))("Starting")).not.toThrow();
  });

});

describe("records that take the place of others", () => {
  /** An owner's folder with records, and others ready in `restoring`. */
  function twoSets() {
    const home = openHome(path.join(dir, "RelationshipOS"));
    for (const [at, what] of [[home, "old"], [openHome(home.restoring), "new"]] as const) {
      mkdirSync(at.data);
      writeFileSync(path.join(at.data, "records"), what);
      writeFileSync(at.key, `${what} key`);
    }
    return { home, aside: path.join(home.root, "set aside") };
  }
  const found = (folder: string) => ["data/records", "key"].map((f) => readFileSync(path.join(folder, f), "utf8"));

  it("leave the old ones and their key whole", () => {
    const { home, aside } = twoSets();
    writeFileSync(`${home.key}.incoming`, "left by a restore cut short");
    changePlaces(home, aside);
    expect(found(home.root)).toEqual(["new", "new key"]);
    expect(existsSync(`${home.key}.incoming`)).toBe(false); // Or the next start would put it over the new key.
    expect(found(aside)).toEqual(["old", "old key"]);
    expect(mode(aside)).toBe(0o700);
    putBack(home); // What the next start does, even when the computer stopped right here.
    expect(found(home.root)).toEqual(["new", "new key"]);
  });

  it.each([0, 1, 2, 3, 4])("change nothing when that stops after %i moves, by an error or with the computer", (moves) => {
    const { home, aside } = twoSets();
    let left = moves;
    const stops = (real: typeof fs.renameSync) => (from: fs.PathLike, to: fs.PathLike) => {
      if (left-- <= 0) throw new Error("ENOSPC: no space left on device");
      real(from, to);
    };
    // Nothing can be put back either while every move is refused: as if the computer had stopped.
    withFile("renameSync", stops, () => (moves < 4 ? expect(() => changePlaces(home, aside)).toThrow("ENOSPC") : changePlaces(home, aside)));
    putBack(home);
    expect(found(home.root)).toEqual(moves < 4 ? ["old", "old key"] : ["new", "new key"]);
    expect(existsSync(aside)).toBe(moves === 4);
  });
});

describe("stopping the database", () => {
  /** A stand-in for pg_ctl that notes it was called, and another program holding the process number Postgres left behind. */
  async function stopWith(argument: string) {
    const home = openHome(path.join(dir, "RelationshipOS"));
    mkdirSync(home.data);
    const called = path.join(dir, "called");
    writeFileSync(path.join(dir, "pg_ctl"), `#!/bin/sh\ntouch "${called}"\n`, { mode: 0o700 });
    const other = spawn("/bin/sh", ["-c", "read -r end", "sh", argument.replace("<data>", home.data)]);
    writeFileSync(path.join(home.data, "postmaster.pid"), `${other.pid}\n${home.data}\n`);
    await new Database(dir, home, path.join(dir, "log")).stop();
    other.kill();
    return existsSync(called);
  }

  it("never stops another program that has its number since a power cut, and does not fail over it", async () => {
    expect(await stopWith("another program")).toBe(false);
  });

  it("stops the one that has these records open", async () => {
    expect(await stopWith("<data>")).toBe(true);
  });
});

describe("what went wrong", () => {
  it("is what the database said, not the query it was asked", () => {
    const failed = new Error("Failed query: CREATE TYPE deal_stage", { cause: new Error("No space left on device") });
    expect(reason(failed)).toBe("No space left on device");
    expect(reason(new Plain("Make some room.", { cause: failed }))).toBe("Make some room.");
    expect(trace(failed)).toMatch(/Failed query[^]*Because: Error: No space left on device/);
  });
});

describe("the tick", () => {
  it("brings back the server's answer, or says it had none", async () => {
    const seen: unknown[] = [];
    const server = createHttpServer((req, res) => {
      seen.push([req.method, req.url, req.headers.authorization, req.headers["x-rmos-app"], req.headers.connection]);
      res.writeHead(seen.length === 1 ? 200 : 500).end('{"ok":true}');
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const tick = () => AppServer.prototype.tick.call({ url } as AppServer, { app: "a", cron: "c", encryption: "" }, 5_000);
    await expect(tick()).resolves.toBe('{"ok":true}');
    await expect(tick()).rejects.toThrow("the server answered 500");
    expect(seen[0]).toEqual(["POST", "/api/cron/tick", "Bearer c", "a", "close"]);
    server.close();
  });
});

describe("the database's socket", () => {
  it("sits beside the data, or in a private temporary folder when that path is too long for one", () => {
    const near = openHome(path.join(dir, "RelationshipOS"));
    expect(socketFolder(near)).toBe(near.run);
    expect(mode(near.run)).toBe(0o700);
    const far = openHome(path.join(dir, "a long name ".repeat(9), "RelationshipOS"));
    const socket = socketFolder(far);
    expect(socket).not.toBe(far.run);
    expect(mode(socket)).toBe(0o700);
    rmSync(socket, { recursive: true });
  });

  it("is the only way in, and its path may hold spaces and quotes", () => {
    const conf = settings("/Users/o'neil/Application Support/run");
    expect(conf).toContain("listen_addresses = ''\n");
    expect(conf).toContain(`unix_socket_directories = '"/Users/o''neil/Application Support/run"'\n`);
  });
});

describe("the server's environment", () => {
  const env = serverEnv({ DATABASE_URL: "postgres:///relationship_os", PGHOST: "/run" }, 37770, { app: "a", cron: "c", encryption: "k" }, {
    NODE_ENV: "development",
    HOME: "/Users/me",
    HTTPS_PROXY: "http://proxy:8080",
    DATABASE_URL: "postgres://elsewhere/other",
    CLERK_SECRET_KEY: "sk_live",
    LLM_API_KEY: "sk-other",
    NODE_OPTIONS: "--inspect",
    SENDBLUE_API_KEY_ID: "x",
  });

  it("holds what the app needs and nothing else of the owner's", () => {
    expect(env).toMatchObject({ HOME: "/Users/me", HTTPS_PROXY: "http://proxy:8080", DATABASE_URL: "postgres:///relationship_os", PGHOST: "/run", HOSTNAME: "127.0.0.1", PORT: "37770" });
    expect(env).toMatchObject({ NODE_ENV: "production", CLERK_SECRET_KEY: "", RMOS_APP_SECRET: "a", CRON_SECRET: "c", RMOS_ENCRYPTION_KEY: "k", DEV_USER_ID: "owner" });
    for (const name of ["LLM_API_KEY", "NODE_OPTIONS", "SENDBLUE_API_KEY_ID"]) expect(env).not.toHaveProperty(name);
  });

  it("keeps its port when it can and takes another when it cannot", async () => {
    const taken = createServer();
    const port = await new Promise<number>((resolve) => taken.listen(0, "127.0.0.1", () => resolve((taken.address() as { port: number }).port)));
    expect(await freePort(port)).not.toBe(port);
    await new Promise((resolve) => taken.close(resolve));
    expect(await freePort(port)).toBe(port);
  });
});

describe("the window", () => {
  const screens = [{ x: 0, y: 25, width: 1440, height: 875 }];

  it("comes back where it was, unless that screen is gone", () => {
    const place = { x: 100, y: 60, width: 900, height: 700 };
    expect(placeOn(place, screens)).toEqual(place);
    expect(placeOn({ ...place, x: 2000 }, screens)).toEqual({ width: 900, height: 700 });
    expect(placeOn({ ...place, y: -400 }, screens)).toEqual({ width: 900, height: 700 });
    for (const nothing of [null, {}, { x: "1" }, []]) expect(placeOn(nothing, screens)).toEqual({ width: 1180, height: 820 });
  });

  it("sends only web and mail links to other programs", () => {
    for (const url of ["https://example.com", "http://example.com", "mailto:sam@example.com"]) expect(opensOutside(url), url).toBe(true);
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "data:text/html,x", "x-apple.systempreferences:", "smb://host/share", "nonsense"]) expect(opensOutside(url), url).toBe(false);
  });

  it("knows its own pages from look-alikes", () => {
    const own = "http://127.0.0.1:37770";
    expect(sameOrigin(`${own}/people`, own)).toBe(true);
    for (const url of ["http://127.0.0.1:37771/people", "http://127.0.0.1:37770.evil.com/", "http://127.0.0.1:37770@evil.com/", "https://127.0.0.1:37770/", "about:blank", ""]) expect(sameOrigin(url, own), url).toBe(false);
    expect(sameOrigin(own, undefined)).toBe(false);
  });
});

describe("the morning brief's notification", () => {
  it("shows the first lines of a brief that was just written", () => {
    expect(briefToShow({ ok: true, results: [{ sent: false }, { sent: true, text: "Good morning.\n\nPriya is waiting.\nSam: deck.\nMore" }] })).toBe("Good morning.\nPriya is waiting.\nSam: deck.");
    const long = briefToShow({ results: [{ sent: true, text: "word ".repeat(100) }] })!;
    expect(long.length).toBeLessThanOrEqual(220);
    expect(long.endsWith("word…")).toBe(true);
  });

  it("shows nothing when there is none", () => {
    for (const answer of [null, {}, { results: [] }, { results: "x" }, { results: [null, { sent: true }, { sent: true, text: "  " }, { sent: false, text: "x" }] }]) expect(briefToShow(answer)).toBeNull();
  });
});

describe("backups", () => {
  it("beyond the last thirty go, and one the owner locked fails nothing", () => {
    const names = Array.from({ length: 33 }, (_, i) => `${nameFor(new Date(2026, 0, i + 1, 9), "daily")}.backup`);
    names.forEach((name, i) => {
      writeFileSync(path.join(dir, name), "");
      fs.utimesSync(path.join(dir, name), i + 1, i + 1);
    });
    const locked = (real: typeof fs.rmSync) => (file: fs.PathLike, how?: fs.RmOptions) => {
      if (String(file).endsWith(names[1])) throw new Error("EPERM: operation not permitted");
      real(file, how);
    };
    const logged: string[] = [];
    withFile("rmSync", locked, () => prune(dir, (line) => logged.push(line)));
    expect(fs.readdirSync(dir).sort()).toEqual([names[1], ...names.slice(3)]);
    expect(logged).toEqual([expect.stringContaining("EPERM")]);
  });

  it("are named by the owner's clock and why they were made", () => {
    expect(nameFor(new Date(2026, 0, 2, 9, 5, 7), "before restore")).toBe("2026-01-02 09.05.07 before restore");
  });

  it("are due when there is none, or the last is over twenty hours old", () => {
    const home = openHome(dir);
    expect(backupDue(home)).toBe(true);
    writeFileSync(path.join(home.backups, "x daily.backup"), "");
    expect(backupDue(home)).toBe(false);
    expect(backupDue(home, Date.now() + 21 * 3_600_000)).toBe(true);
  });
});

describe("the install script", () => {
  it("is valid and offers only what is there", () => {
    execFileSync("bash", ["-n", "scripts/mac-app.sh"]);
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(Object.keys(scripts).filter((s) => s.startsWith("mac:"))).toEqual(["mac:install", "mac:uninstall"]);
  });
});
