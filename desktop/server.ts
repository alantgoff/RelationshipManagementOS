import { fork, type ChildProcess } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

/** The header the app's own requests carry; src/server/local-only.ts refuses any without it. */
export const APP_HEADER = "x-rmos-app";
/** Kept from one start to the next when it is free, because a page's saved choices belong to its address. */
const PREFERRED_PORT = 37770;
const START_WAIT = 60_000;
/** An answer being worked out gets this long to finish. */
const STOP_WAIT = 8_000;

const PASSED_ON = ["PATH", "HOME", "LANG", "TZ", "TMPDIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"];

export interface ServerSecrets {
  /** Sent by the window with every request. New at each launch. */
  app: string;
  /** Sent with the brief's tick. New at each launch. */
  cron: string;
  /** The owner's key, kept with their records. */
  encryption: string;
}

/** Everything the server is told. The rest of the owner's environment stays out of it, so nothing set there for other work changes the app. */
export function serverEnv(database: Record<string, string>, port: number, secrets: ServerSecrets, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(PASSED_ON.filter((name) => from[name]).map((name) => [name, from[name]])),
    ...database,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
    CLERK_SECRET_KEY: "",
    ALLOW_DEV_AUTH: "1",
    DEV_USER_ID: "owner",
    RMOS_APP_SECRET: secrets.app,
    CRON_SECRET: secrets.cron,
    RMOS_ENCRYPTION_KEY: secrets.encryption,
  };
}

const tryPort = (port: number) =>
  new Promise<number | null>((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(null));
    probe.listen(port, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : null));
    });
  });

export async function freePort(preferred = PREFERRED_PORT): Promise<number> {
  const port = (await tryPort(preferred)) ?? (await tryPort(0));
  if (!port) throw new Error("no free port on 127.0.0.1");
  return port;
}

/** The app's server, running. */
export class AppServer {
  private stopping = false;
  readonly url: string;

  private constructor(
    private readonly child: ChildProcess,
    port: number,
  ) {
    this.url = `http://127.0.0.1:${port}`;
  }

  /** Starts it and waits until it answers. `died` is called if it later goes without being asked to. */
  static async start(o: { keeper: string; entry: string; database: Record<string, string>; secrets: ServerSecrets; log: string; died: () => void }): Promise<AppServer> {
    const port = await freePort();
    const log = openSync(o.log, "a", 0o600);
    const child = fork(o.keeper, [o.entry], { env: serverEnv(o.database, port, o.secrets), execArgv: [], stdio: ["ignore", log, log, "ipc"] });
    closeSync(log);
    const server = new AppServer(child, port);
    let answered = false;
    child.once("exit", () => {
      if (answered && !server.stopping) o.died();
    });
    for (const until = Date.now() + START_WAIT; Date.now() < until; await sleep(50)) {
      if (child.exitCode !== null || child.signalCode) break;
      const answer = await fetch(`${server.url}/icon.svg`, { method: "HEAD", headers: { [APP_HEADER]: o.secrets.app } }).catch(() => null);
      if (answer?.ok) {
        answered = true;
        return server;
      }
    }
    await server.stop();
    throw new Error("the app's own server did not answer");
  }

  /**
   * Has the server do what is due, and returns its answer. Not with fetch, which
   * gives up after five minutes: a model on this computer may need longer. On a
   * connection of its own, as one kept open would keep the server from stopping.
   */
  tick(secrets: ServerSecrets, wait: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const headers = { authorization: `Bearer ${secrets.cron}`, [APP_HEADER]: secrets.app };
      const asked = request(`${this.url}/api/cron/tick`, { method: "POST", headers, agent: false, signal: AbortSignal.timeout(wait) }, (answer) => {
        let text = "";
        answer.setEncoding("utf8").on("data", (piece) => (text += piece)).on("error", reject);
        answer.on("end", () => (answer.statusCode === 200 ? resolve(text) : reject(new Error(`the server answered ${answer.statusCode}`))));
      });
      asked.on("error", reject).end();
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const { child } = this;
    if (child.exitCode !== null || child.signalCode) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), STOP_WAIT);
    await gone;
    clearTimeout(force);
  }
}
