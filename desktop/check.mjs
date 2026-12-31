import { execFileSync, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Drives the real packaged app the way the owner would and proves it holds up:
 *
 *   node desktop/check.mjs <the app> <folder for screenshots and logs>
 *
 * Runs on a Mac and on Linux (under xvfb-run, as a user other than root). It
 * keeps its records in a temporary folder, so it never touches real ones.
 */
const { _electron, expect } = createRequire(import.meta.url)("@playwright/test");

const [bundle, results] = process.argv.slice(2).map((p) => path.resolve(p));
if (!bundle || !results) throw new Error("node desktop/check.mjs <the app> <folder for screenshots and logs>");
mkdirSync(results, { recursive: true });
const mac = process.platform === "darwin";
const executablePath = path.join(bundle, mac ? "Contents/MacOS/Relationship OS" : "Relationship OS");
// A space in the path, as in "Application Support".
const scratch = mkdtempSync(path.join(tmpdir(), "rmos check "));
const PATH = "/usr/bin:/bin";

let step = "";
const proves = async (what, run) => {
  step = what;
  const from = Date.now();
  await run();
  console.log(`ok    ${what} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
};
const must = (truth, why) => {
  if (!truth) throw new Error(why);
};

/** Running, and not a finished process whose place in the list has yet to be cleared. */
const alive = (pid) => /^[^Z]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());

const processes = () =>
  execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));

/** Every process the running app is made of: its descendants, and the database, which is nobody's child. */
function family(root, home) {
  const rows = processes();
  const found = new Set([root, ...rows.filter((r) => r.command.includes(`-D ${home}/data`)).map((r) => r.pid)]);
  for (let before = 0; before !== found.size; ) {
    before = found.size;
    for (const r of rows) if (found.has(r.ppid)) found.add(r.pid);
  }
  return [...found];
}

/** The app's own server, by its parent: a name alone could be anyone's. */
const serverOf = ({ pids: [app] }) => processes().find((p) => p.ppid === app && /next-server|keeper\.js/.test(p.command)).pid;

async function allGone(pids, within = 15_000) {
  for (const until = Date.now() + within; Date.now() < until; await sleep(100)) if (!pids.some(alive)) return;
  throw new Error(`left running: ${pids.filter(alive).join(", ")}`);
}

const env = (home) => {
  const pass = Object.fromEntries(["HOME", "DISPLAY", "XAUTHORITY", "TMPDIR", "USER"].filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
  return { ...pass, PATH, RMOS_HOME: home };
};

/** Opens the app and waits for its window, at This week unless `damaged` says that cannot be shown. `file` is the backup to pick if it asks. */
async function launch(home, { damaged = false, file } = {}) {
  const app = await _electron.launch({ executablePath, env: env(home) });
  if (file) await answerDialogs(app, file);
  let page;
  for (const until = Date.now() + 60_000; !page && Date.now() < until; await sleep(50)) page = app.windows().find((w) => w.url().startsWith("http://127.0.0.1:"));
  if (!page) throw new Error(`no window; the log says:\n${readFileSync(path.join(home, "logs/app.log"), "utf8")}`);
  if (!damaged) await expect(page.getByRole("heading", { level: 1, name: "This week" })).toBeVisible({ timeout: 30_000 });
  const pids = family(app.process().pid, home);
  must(pids.length >= 4, `expected the app, its helpers, the server and the database, found ${pids.length} processes`);
  return { app, page, pids, home, url: new URL(page.url()).origin };
}

async function quit({ app, pids }) {
  await app.evaluate(({ app }) => app.quit()).catch(() => {}); // It may be gone before it can answer.
  await allGone(pids);
}

const choose = (app, id) => app.evaluate(({ Menu }, item) => Menu.getApplicationMenu().getMenuItemById(item).click(), id);

/** Answers the app's dialogs with the button that restores, if there is one, or the first; and picks `file` when asked for one. */
const answerDialogs = (app, file) =>
  app.evaluate(({ dialog }, picked) => {
    globalThis.asked = [];
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1);
      globalThis.asked.push(`${options.message}: ${options.detail}`);
      return { response: Math.max(0, options.buttons.findIndex((b) => b.startsWith("Restore"))), checkboxChecked: false };
    };
    dialog.showOpenDialog = async () => ({ canceled: !picked, filePaths: picked ? [picked] : [] });
  }, file);
const asked = (app) => app.evaluate(() => globalThis.asked);

async function addPerson(page, name) {
  await page.goto(`${new URL(page.url()).origin}/people/new`);
  await page.getByLabel("Full name").fill(name);
  await page.getByRole("button", { name: "Create person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}$/);
}

async function people(page) {
  await page.goto(`${new URL(page.url()).origin}/people`);
  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible();
  return page.locator("main").innerText();
}

const backups = (home, why) => readdirSync(path.join(home, "backups")).filter((f) => f.endsWith(`${why}.backup`));
const shot = (page, name) => page.screenshot({ path: path.join(results, `${name}.png`) });

const logOf = (home) => readFileSync(path.join(home, "logs/app.log"), "utf8");

/** Waits for the window to be on the server the app has just started, which may be at another port. The log counts `from` where it stood before. */
async function backAgain(what, { page, home }, since, from) {
  const started = () => logOf(home).slice(from).split(since).slice(1).join(since).match(/Ready at (\S+)\n/g)?.at(-1);
  await waitFor(what, started);
  await page.waitForURL(`${started().trim().split(" ").at(-1)}/`);
  await expect(page.getByRole("heading", { level: 1, name: "This week" })).toBeVisible({ timeout: 30_000 });
}

/** Restores through the menu, then waits for the app to be back. */
async function restore(running, file) {
  const from = logOf(running.home).length;
  await answerDialogs(running.app, file);
  await choose(running.app, "restore");
  await backAgain("the restore", running, "Restored ", from);
}

async function waitFor(what, test, every = 100) {
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(every)) if (await test()) return;
  throw new Error(`waited for ${what}`);
}

/** A model on this computer that does as it is asked, for as long as this check runs. */
const MODEL_KEY = "check-key-0123456789";
async function standInModel() {
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${MODEL_KEY}`) return void res.writeHead(401).end("{}");
    if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: [{ id: "check-model" }] }));
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, tools } = JSON.parse(body);
    const checking = tools?.[0].function.name === "report_word" && messages.at(-1).role === "user";
    const word = () => ({ word: /The word is (\w+)/.exec(messages[0].content)[1] });
    const message = checking ? { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "report_word", arguments: JSON.stringify(word()) } }] } : { content: "Hello from the model." };
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return `http://127.0.0.1:${server.address().port}/v1`;
}

/** Every file in the app, and when it last changed. */
const contents = () => readdirSync(bundle, { recursive: true }).sort().map((f) => `${f} ${statSync(path.join(bundle, f)).mtimeMs}`);

const home = path.join(scratch, "RelationshipOS");
const asBuilt = contents();
const appLog = () => logOf(home);
let running;
try {
  await proves("a first launch reaches This week with no Postgres, Node or Homebrew on the path", async () => {
    for (const tool of ["node", "postgres", "initdb", "brew"]) must(spawnSync("/usr/bin/which", [tool], { env: { PATH } }).status !== 0, `${tool} is on the path`);
    running = await launch(home);
    await shot(running.page, "1-first-launch");
  });

  await proves("a request without the secret is refused, whatever it asks for", async () => {
    for (const asks of ["/", "/people", "/people.rsc", "/people/x.css", "/api/export?format=json", "/api/export.json", "/icon.svg", "/api/cron/tick", "/_next/image?url=/icon.svg&w=64&q=75"]) {
      for (const headers of [{}, { "x-rmos-app": "0".repeat(64) }]) {
        const { status } = await fetch(running.url + asks, { headers, redirect: "manual" });
        must(status === 403, `${asks} answered ${status}`);
      }
      const { status } = await fetch(running.url + asks, { method: "POST", headers: { "next-action": "0".repeat(42), origin: running.url }, body: "[]" });
      must(status === 403, `POST ${asks} answered ${status}`);
    }
  });

  await proves("the owner's files are readable only by them", () => {
    for (const [name, mode] of [["", 0o700], ["data", 0o700], ["backups", 0o700], ["logs", 0o700], ["key", 0o600], ["logs/app.log", 0o600]]) {
      const found = statSync(path.join(home, name)).mode & 0o777;
      must(found === mode, `${name || "the folder"} is ${found.toString(8)}`);
    }
  });

  await proves("a page can copy, but gets no Node and no other permission", async () => {
    const got = await running.page.evaluate(async () => ({
      copied: await navigator.clipboard.writeText("copied").then(() => true, (e) => e.message),
      read: await navigator.clipboard.readText().then(() => true, () => false),
      notify: await Notification.requestPermission(),
      node: typeof globalThis.require + typeof globalThis.process,
    }));
    must(got.copied === true && !got.read && got.notify === "denied" && got.node === "undefinedundefined", JSON.stringify(got));
  });

  await proves("links to other sites open in the browser, never in the window", async () => {
    const { app, page, url } = running;
    await app.evaluate(({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (to) => void globalThis.opened.push(to);
    });
    await page.evaluate(() => {
      window.open("https://example.com/a");
      window.open("file:///etc/hosts");
      const link = document.body.appendChild(document.createElement("a"));
      link.href = "mailto:sam@example.com";
      link.click();
    });
    await page.evaluate(() => void (location.href = "https://example.com/b"));
    await waitFor("the links", async () => (await app.evaluate(() => globalThis.opened.length)) >= 3);
    const opened = await app.evaluate(() => globalThis.opened.sort());
    must(opened.join() === "https://example.com/a,https://example.com/b,mailto:sam@example.com", `opened ${opened}`);
    must(page.url().startsWith(url) && app.windows().length === 1, `the window went to ${page.url()}`);
  });

  await proves("a record can be written, and the menu goes to it", async () => {
    await addPerson(running.page, "Priya Before");
    await choose(running.app, "people");
    await running.page.waitForURL("**/people");
    await expect(running.page.locator("main")).toContainText("Priya Before");
    await shot(running.page, "2-people");
  });

  await proves("the assistant saves what it can read with no model, and answers with one, whose key is written nowhere", async () => {
    const { app, page } = running;
    await choose(app, "assistant");
    await page.waitForURL("**/assistant");
    const say = async (words) => {
      await page.getByRole("textbox", { name: "Message" }).fill(words);
      await page.keyboard.press("Enter");
    };
    const said = (words) => expect(page.getByTestId("from-assistant").filter({ hasText: words })).toBeVisible({ timeout: 30_000 });
    await say("Coffee with Priya Before today");
    await said("Saved: Priya Before");
    await page.getByLabel("Provider").selectOption({ label: "Another provider" });
    await page.getByLabel("Address").fill(await standInModel());
    await page.getByLabel("Key", { exact: true }).fill(MODEL_KEY);
    await page.getByRole("button", { name: "Find models" }).click();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Connect a model/ })).toHaveCount(0, { timeout: 30_000 });
    await say("hello there");
    await said("Hello from the model.");
    await shot(page, "3-assistant");
    for (const file of readdirSync(path.join(home, "logs"))) must(!readFileSync(path.join(home, "logs", file), "utf8").includes(MODEL_KEY), `the key is in ${file}`);
  });

  await proves("an export downloads", async () => {
    const file = path.join(results, "export.json");
    await running.app.evaluate(({ session }, to) => session.defaultSession.once("will-download", (_e, item) => item.setSavePath(to)), file);
    await choose(running.app, "settings");
    await running.page.getByRole("button", { name: "Show everything now" }).click();
    await running.page.getByRole("link", { name: "JSON" }).click();
    await waitFor("the file", () => existsSync(file) && statSync(file).size > 0);
    must(JSON.parse(readFileSync(file, "utf8")).people[0].fullName === "Priya Before", "the export has other people in it");
    must(!readFileSync(file, "utf8").includes(MODEL_KEY), "the export has the model's key in it");
  });

  await proves("opening it twice gives one app", async () => {
    const second = spawnSync(executablePath, mac ? [] : ["--no-sandbox"], { env: env(home), timeout: 20_000 });
    must(second.status === 0, `the second ended with ${second.status ?? second.signal}`);
    must(alive(running.pids[0]), "the first is gone");
  });

  await proves("closing the window leaves the app in the Dock on a Mac", async () => {
    if (!mac) return;
    const visible = () => running.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    await running.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await waitFor("the window to hide", async () => !(await visible()));
    await running.app.evaluate(({ app }) => app.emit("activate"));
    await waitFor("the window to come back", visible);
  });

  await proves("after quitting nothing is left running, and the records are there on reopening", async () => {
    await quit(running);
    running = await launch(home);
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
  });

  await proves("a backup then a restore puts the records back, and undoes itself the same way", async () => {
    await answerDialogs(running.app);
    await choose(running.app, "back-up");
    await waitFor("the backup", () => backups(home, "by hand").length === 1);
    const file = path.join(home, "backups", backups(home, "by hand")[0]);
    must((statSync(file).mode & 0o777) === 0o600, "others can read the backup");
    await addPerson(running.page, "Sam After");
    await restore(running, file);
    const after = await people(running.page);
    must(after.includes("Priya Before") && !after.includes("Sam After"), `after the restore: ${after}`);
    await shot(running.page, "4-restored");
    must(backups(home, "before restore").length === 1, "what was there was not backed up first");
    must((await asked(running.app)).length === 1, `dialogs: ${await asked(running.app)}`);
    running.pids = family(running.pids[0], home);
  });

  await proves("a file that is not a backup changes nothing", async () => {
    await answerDialogs(running.app, path.join(results, "export.json"));
    await choose(running.app, "restore");
    await waitFor("the answer", async () => (await asked(running.app)).length > 0);
    must((await asked(running.app))[0].includes("Nothing was changed"), String(await asked(running.app)));
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
  });

  await proves("after the app is killed nothing is left running, and it opens again", async () => {
    process.kill(running.pids[0], "SIGKILL");
    await allGone(running.pids);
    running = await launch(home);
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
  });

  await proves("killed in the middle of a restore, it leaves nothing running or lying about, and loses nothing", async () => {
    const before = appLog().length;
    const saved = backups(home, "before restore").length;
    const pids = family(running.pids[0], home);
    await answerDialogs(running.app, path.join(home, "backups", backups(home, "by hand")[0]));
    await choose(running.app, "restore");
    // What is there has just been backed up, so the backup is now going into a new database: the only moment that counts, and a short one.
    await waitFor("the restore to begin", () => backups(home, "before restore").length > saved, 2);
    process.kill(running.pids[0], "SIGKILL");
    await allGone(pids);
    must(!appLog().slice(before).includes("Restored"), "it had finished, so this proves nothing");
    running = await launch(home);
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
    const left = readdirSync(path.join(home, "backups")).filter((f) => !f.endsWith(".backup"));
    must(!left.length, `left in the backups folder: ${left}`);
  });

  await proves("it opens again when only the database outlived it", async () => {
    const database = Number(readFileSync(path.join(home, "data/postmaster.pid"), "utf8").split("\n")[0]);
    const rest = running.pids.filter((pid) => pid === running.pids[0] || family(running.pids[0], home).includes(pid)).filter((pid) => !family(database, home).includes(pid));
    for (const pid of rest.reverse()) process.kill(pid, "SIGKILL"); // The app last: what waits beside the database acts when it goes.
    await allGone(rest);
    must(alive(database), "the database went too, so this proves nothing");
    running = await launch(home);
    must(!alive(database), "the old database is still running");
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
    await quit(running);
  });

  await proves("it says so when its server stops by itself, and starts it again", async () => {
    running = await launch(home);
    await answerDialogs(running.app);
    const from = appLog().length;
    process.kill(serverOf(running), "SIGKILL");
    await backAgain("it to start again", running, "The server stopped by itself", from);
    must((await asked(running.app))[0].startsWith("Relationship OS stopped working"), String(await asked(running.app)));
    must((await people(running.page)).includes("Priya Before"), "the person is gone");
    running.pids = [...running.pids, ...family(running.pids[0], home)];
    await quit(running);
  });

  await proves("the earlier install's records move in, and a first try that fails does not open empty", async () => {
    // The first app's own database, answering on a port as Homebrew's would, stands in for the earlier install.
    const pgCtl = path.join(bundle, mac ? "Contents/Resources" : "resources", "postgres/bin/pg_ctl");
    const port = 54329;
    const moved = path.join(scratch, "moved in");
    mkdirSync(moved, { recursive: true });
    writeFileSync(path.join(moved, "moving-in.json"), JSON.stringify({ database: `postgres://owner@127.0.0.1:${port}/relationship_os` }));
    const log = () => (existsSync(path.join(moved, "logs/app.log")) ? readFileSync(path.join(moved, "logs/app.log"), "utf8") : "");

    const failing = spawn(executablePath, mac ? [] : ["--no-sandbox"], { env: env(moved), stdio: "ignore" });
    await waitFor("it to say what went wrong", () => log().includes("could not be copied in"));
    await waitFor("it to stop its database", () => !existsSync(path.join(moved, "data/postmaster.pid")));
    must(!log().includes("Ready at"), "it opened anyway");
    const left = family(failing.pid, moved);
    failing.kill("SIGKILL"); // It is waiting for an answer to its message.
    await allGone(left);

    mkdirSync(path.join(home, "run"), { recursive: true });
    execFileSync(pgCtl, ["start", "-w", "-s", "-D", path.join(home, "data"), "-l", path.join(scratch, "earlier.log"), "-o", `-c listen_addresses=127.0.0.1 -c port=${port}`], { env: { PATH, LC_ALL: "C" } });
    try {
      running = await launch(moved);
      must((await people(running.page)).includes("Priya Before"), "the person did not come");
      must(!existsSync(path.join(moved, "moving-in.json")), "the note is still there");
      await quit(running);
    } finally {
      execFileSync(pgCtl, ["stop", "-w", "-s", "-m", "fast", "-D", path.join(home, "data")], { env: { PATH, LC_ALL: "C" } });
    }
    running = await launch(home);
    must((await people(running.page)).includes("Priya Before"), "the earlier database changed");
    await quit(running);
  });

  await proves("a backup opens on another Mac, key and all", async () => {
    const other = path.join(scratch, "another Mac, whose folder has a much longer name than a socket path can hold in one piece", "RelationshipOS");
    running = await launch(other);
    await people(running.page);
    must(readFileSync(path.join(other, "key"), "utf8") !== readFileSync(path.join(home, "key"), "utf8"), "the two keys are the same");
    const file = path.join(scratch, "from the first.backup");
    cpSync(path.join(home, "backups", backups(home, "by hand")[0]), file);
    await restore(running, file);
    must((await people(running.page)).includes("Priya Before"), "the person did not come");
    must(readFileSync(path.join(other, "key"), "utf8") === readFileSync(path.join(home, "key"), "utf8"), "the key did not come");
    running.pids = family(running.pids[0], other);
    await quit(running);
  });

  /** The folders that records were set aside in, each with the database and its key. */
  const setAside = () => readdirSync(home).filter((f) => f.endsWith("set aside") && ["data/PG_VERSION", "key"].every((part) => existsSync(path.join(home, f, part))));

  await proves("records too damaged to back up are set aside, and a backup takes their place", async () => {
    for (const f of readdirSync(path.join(home, "data/base"), { recursive: true })) {
      const file = path.join(home, "data/base", f);
      if (!statSync(file).isFile()) continue;
      const bytes = readFileSync(file);
      const at = bytes.indexOf("Priya Before");
      if (at >= 0) writeFileSync(file, bytes.fill(0xff, at, at + 12));
    }
    const file = path.join(home, "backups", backups(home, "by hand")[0]);
    running = await launch(home, { damaged: true });
    await answerDialogs(running.app);
    await choose(running.app, "back-up");
    await waitFor("the backup to fail", async () => (await asked(running.app)).length > 0);
    must((await asked(running.app))[0].includes("Part of your records is damaged"), String(await asked(running.app)));
    await restore(running, file);
    must((await people(running.page)).includes("Priya Before"), "the person did not come back");
    must((await asked(running.app))[1]?.startsWith("What you have now could not be backed up: invalid page"), String(await asked(running.app)));
    must(setAside().length === 1, "the damaged records were not kept");
    running.pids = family(running.pids[0], home);
    await quit(running);
  });

  /** Whether the owner is told why, and going back to a backup then opens the app. */
  async function comesBack(why, kept) {
    const said = await asked(running.app);
    must(said.some((m) => m.startsWith("Relationship OS could not start") && m.includes(why)) && said.at(-1).startsWith("Go back to this backup?"), `asked: ${said}`);
    must((await people(running.page)).includes("Priya Before"), "the person did not come back");
    must(setAside().length === kept && !existsSync(path.join(home, "restoring")), `in the folder: ${readdirSync(home)}`);
  }

  await proves("a database that will not start after a power cut offers a backup, and opens with it", async () => {
    running = await launch(home);
    const pids = family(running.pids[0], home);
    for (const pid of pids) process.kill(pid, "SIGKILL");
    await allGone(pids);
    must(existsSync(path.join(home, "data/postmaster.pid")), "the database had time to tidy up, so this proves nothing");
    rmSync(path.join(home, "data/global/pg_control"));
    running = await launch(home, { file: path.join(home, "backups", backups(home, "by hand")[0]) });
    await comesBack("starting its database", 2);
  });

  await proves("so does a lost key, with the database gone the same way", async () => {
    await answerDialogs(running.app, path.join(home, "backups", backups(home, "by hand")[0]));
    const [database] = readFileSync(path.join(home, "data/postmaster.pid"), "utf8").split("\n");
    const from = appLog().length;
    renameSync(path.join(home, "key"), path.join(scratch, "lost key"));
    for (const pid of family(Number(database), home)) process.kill(pid, "SIGKILL");
    process.kill(serverOf(running), "SIGKILL");
    await backAgain("the restore", running, "Restored ", from);
    await comesBack("is missing", 2); // Set aside as well, but without a key it is not counted.
    running.pids = family(running.pids[0], home);
    await quit(running);
  });

  await proves("nothing was written into the app itself, which would break its signature", () => {
    accessSync(path.join(bundle, mac ? "Contents/Resources" : "resources", "server/.next/server"), constants.W_OK); // Or this proves nothing.
    const changed = contents().filter((f) => !asBuilt.includes(f));
    must(!changed.length, changed.join("\n"));
  });
  console.log("All of it holds.");
} catch (err) {
  console.error(`FAILED ${step}\n${err.stack}`);
  process.exitCode = 1;
  for (const page of running?.app.windows() ?? []) await shot(page, "failed").catch(() => {});
  running?.app.process().kill("SIGKILL");
} finally {
  if (existsSync(path.join(home, "logs"))) cpSync(path.join(home, "logs"), path.join(results, "logs"), { recursive: true });
  if (!process.exitCode) rmSync(scratch, { recursive: true, force: true }); // After a failure the records are worth a look.
  process.exit();
}
