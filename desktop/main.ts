import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, powerMonitor, screen, session, shell, type MessageBoxOptions, type WebPreferences } from "electron";
import { EXTENSION, readHeader, restoreBackup } from "./backup";
import { briefToShow, osascriptArgs } from "./brief";
import { Database, DATABASE } from "./database";
import { defaultRoot, logFile, logTo, openHome, openKey, Plain } from "./home";
import { backUp, backupDue, openRecords, type RecordsOptions } from "./records";
import { APP_HEADER, AppServer, type ServerSecrets } from "./server";
import { opensOutside, placeOn, sameOrigin, waitingPage } from "./window";

/** The Mac app: starts the database and the server, shows them in one window, and stops both on quitting. */

const TITLE = "Relationship OS";
const mac = process.platform === "darwin";
const MOMENT = 700;
const FIRST_TICK = 30_000;
const TICK = 10 * 60_000;
const TICK_WAIT = 3 * 60_000;
const SAFE: WebPreferences = { contextIsolation: true, sandbox: true, nodeIntegration: false };

process.umask(0o077); // Whatever the app writes is the owner's alone.
const home = openHome(defaultRoot());
const appLog = logFile(home, "app.log");
const log = logTo(appLog);
const placeFile = path.join(home.window, "place.json");
const inApp = (...parts: string[]) => path.join(process.resourcesPath, ...parts);
const newSecret = () => randomBytes(32).toString("hex");
const secrets: ServerSecrets = { app: newSecret(), cron: newSecret(), encryption: "" };
const database = new Database(inApp("postgres", "bin"), home, logFile(home, "database.log"));

let server: AppServer | null = null;
let win: BrowserWindow | null = null;
let waiting: BrowserWindow | null = null;
let waitingFor = "";
let slow: NodeJS.Timeout | undefined;
let quitting = false;
/** What the app is doing, for the message if it fails. */
let doing = "";
let work: Promise<unknown> = Promise.resolve();

/** One long job at a time: a backup never meets a restore, and quitting waits for either to end. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = work.then(job);
  work = next.catch(() => {});
  return next;
}

const records = (): RecordsOptions => ({ home, database: DATABASE, migrations: inApp("migrations"), keyFile: home.key, key: secrets.encryption, app: app.getVersion(), say });

// Starting and stopping

async function startAll(): Promise<void> {
  say(`Starting ${TITLE}…`);
  try {
    doing = "looking for your records";
    secrets.encryption = openKey(home);
    doing = "starting its database";
    await database.start();
    doing = "opening your records";
    await openRecords(database.connect, records());
    await startServer();
    await show("/");
  } finally {
    doneWaiting();
  }
}

async function startServer(): Promise<void> {
  doing = "starting its server";
  secrets.encryption = openKey(home); // A restore brings the key its messages were written with.
  server = await AppServer.start({
    keeper: inApp("app", "keeper.js"),
    entry: inApp("server", "server.js"),
    stopDatabase: database.stopCommand(),
    database: database.env(),
    secrets,
    log: appLog,
    died: () => void serverDied(),
  });
  log(`Ready at ${server.url}`);
}

async function stopServer(): Promise<void> {
  const stopping = server?.stop();
  server = null;
  // The server waits for every connection to end, and the page keeps making them.
  const letGo = setInterval(() => void session.defaultSession.closeAllConnections(), 100);
  await stopping;
  clearInterval(letGo);
}

async function stopAll(): Promise<void> {
  await stopServer();
  await database.stop();
}

async function serverDied(): Promise<void> {
  log("The server stopped by itself");
  server = null;
  if (quitting) return;
  const again = await ask({ type: "error", message: `${TITLE} stopped working`, detail: `Your records are safe. The log is in ${home.logs}.`, buttons: ["Start Again", "Quit"] });
  if (again !== 0) return app.quit();
  await inTurn(async () => {
    await stopAll();
    await startAll();
  }).catch(cannotStart);
}

const reason = (err: unknown) => (err instanceof Error ? err.message.trim() : String(err));

async function cannotStart(err: unknown): Promise<void> {
  log(`Could not start, ${doing}: ${err instanceof Error ? (err.stack ?? err.message) : err}`);
  const why = err instanceof Plain ? err.message : `It stopped while ${doing}: ${reason(err)}`;
  await stopAll().catch((e) => log(`Did not stop cleanly: ${reason(e)}`));
  const choice = await ask({ type: "error", message: `${TITLE} could not start`, detail: `${why}\n\nYour backups are in ${home.backups}, and the log is in ${home.logs}.`, buttons: ["Quit", "Show Log"] });
  if (choice === 1) await shell.openPath(home.logs);
  app.quit();
}

// Windows

/** The window to hang a question on, when it is there to be seen. A question on its own stops everything else on a Mac. */
const parent = (): [BrowserWindow] | [] => (win?.isVisible() ? [win] : []);

const ask = async (options: MessageBoxOptions): Promise<number> => (await dialog.showMessageBox(...(parent() as [BrowserWindow]), { defaultId: 0, ...options })).response;

/** Says what the owner is waiting for, in a small window of its own once it has taken more than a moment. */
function say(what: string): void {
  log(what);
  waitingFor = what;
  if (waiting) void waiting.loadURL(waitingPage(what));
  else slow ??= setTimeout(showWaiting, MOMENT);
}

function showWaiting(): void {
  waiting = new BrowserWindow({ width: 380, height: 120, frame: false, resizable: false, webPreferences: SAFE });
  void waiting.loadURL(waitingPage(waitingFor));
}

function doneWaiting(): void {
  clearTimeout(slow);
  slow = undefined;
  waiting?.destroy();
  waiting = null;
}

function savedPlace() {
  let saved: unknown = null;
  try {
    saved = JSON.parse(readFileSync(placeFile, "utf8"));
  } catch {
    // None yet.
  }
  return placeOn(saved, screen.getAllDisplays().map((d) => d.workArea));
}

const savePlace = () => win && writeFileSync(placeFile, JSON.stringify(win.getNormalBounds()));

function makeWindow(): BrowserWindow {
  // The page's own background, so nothing flashes while it loads.
  const backgroundColor = nativeTheme.shouldUseDarkColors ? "#0c0a09" : "#fafaf9";
  const w = new BrowserWindow({ ...savedPlace(), minWidth: 380, minHeight: 480, show: false, backgroundColor, title: TITLE, webPreferences: SAFE });
  w.on("close", (event) => {
    savePlace();
    if (!mac || quitting) return;
    // The app stays in the Dock so the morning brief still comes. A full-screen window has to leave its space first.
    event.preventDefault();
    if (!w.isFullScreen()) return w.hide();
    w.once("leave-full-screen", () => w.hide());
    w.setFullScreen(false);
  });
  w.on("closed", () => (win = null));
  w.webContents.on("render-process-gone", (_event, gone) => {
    log(`The page stopped: ${gone.reason}`);
    if (!quitting) w.webContents.reload();
  });
  return w;
}

/** Brings the window up, at a page if one is given. Does nothing before the server is there to show. */
async function show(page?: string): Promise<void> {
  if (!server || quitting) return;
  const target = page ?? (win ? null : "/");
  const w = (win ??= makeWindow());
  const loading = target && w.loadURL(server.url + target).catch((err) => log(`Could not open ${target}: ${reason(err)}`));
  if (!w.isVisible()) await loading;
  if (w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function openOutside(url: string): void {
  if (opensOutside(url)) void shell.openExternal(url);
}

/** The window shows this app and nothing else, and only it can talk to the server. */
function lockDown(): void {
  const { defaultSession } = session;
  defaultSession.webRequest.onBeforeSendHeaders((details, done) => {
    const own = sameOrigin(details.url, server?.url);
    done({ requestHeaders: own ? { ...details.requestHeaders, [APP_HEADER]: secrets.app } : details.requestHeaders });
  });
  // The Copy buttons are all that pages need.
  defaultSession.setPermissionRequestHandler((_contents, permission, answer) => answer(permission === "clipboard-sanitized-write"));
  defaultSession.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
  defaultSession.on("will-download", (_event, item) => item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), item.getFilename()) }));
  app.on("web-contents-created", (_event, contents) => {
    const stay = (event: { url: string; preventDefault(): void }) => {
      if (sameOrigin(event.url, server?.url)) return;
      event.preventDefault();
      openOutside(event.url);
    };
    contents.on("will-navigate", stay);
    contents.on("will-redirect", stay);
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (sameOrigin(url, server?.url)) void contents.loadURL(url);
      else openOutside(url);
      return { action: "deny" };
    });
  });
}

// Backups

const makeBackup = (why: string) => inTurn(() => backUp(database.connect, records(), why));

async function backUpNow(): Promise<void> {
  if (!server) return;
  try {
    const file = await makeBackup("by hand");
    log(`Backed up to ${file}`);
    const choice = await ask({ type: "info", message: "Backed up", detail: path.basename(file), buttons: ["OK", "Show"] });
    if (choice === 1) shell.showItemInFolder(file);
  } catch (err) {
    log(`Backup failed: ${reason(err)}`);
    await ask({ type: "error", message: "The backup did not work", detail: `${reason(err)}\n\nYour records are not affected.`, buttons: ["OK"] });
  }
}

async function restoreFromBackup(): Promise<void> {
  if (!server) return;
  const picked = await dialog.showOpenDialog(...(parent() as [BrowserWindow]), { defaultPath: home.backups, filters: [{ name: "Backups", extensions: [EXTENSION] }], properties: ["openFile"] });
  const file = picked.filePaths[0];
  if (!file) return;
  let swapped = false;
  try {
    const { createdAt } = await readHeader(file, inApp("migrations"));
    const from = new Date(createdAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
    const go = await ask({
      type: "warning",
      message: "Go back to this backup?",
      detail: `Your records will be as they were on ${from}. What you have now is backed up first, so you can undo this the same way.`,
      buttons: ["Restore", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    if (go !== 0) return;
    await inTurn(async () => {
      win?.hide();
      say("Restoring your records…");
      await stopServer();
      try {
        await backUp(database.connect, records(), "before restore");
        await restoreBackup(file, database.connect, records());
        swapped = true;
        log(`Restored ${file}`);
      } finally {
        await startServer();
        await show("/");
        doneWaiting();
      }
    });
  } catch (err) {
    log(`Restore failed: ${reason(err)}`);
    if (!server) return cannotStart(err);
    if (!swapped) await ask({ type: "error", message: "The backup was not restored", detail: `${reason(err)}\n\nNothing was changed.`, buttons: ["OK"] });
  }
}

// The morning brief

let ticking = false;
let toldOfBackup = false;

/** Every ten minutes: the day's backup if it is due, then the brief if it is time for one. */
async function tick(): Promise<void> {
  if (!server || quitting || ticking) return;
  ticking = true;
  try {
    if (backupDue(home)) {
      await makeBackup("daily").catch((err) => {
        log(`Daily backup failed: ${reason(err)}`);
        if (!toldOfBackup) notify("Today's backup did not work", reason(err));
        toldOfBackup = true;
      });
    }
    if (!server) return;
    const answer = await fetch(`${server.url}/api/cron/tick`, {
      method: "POST",
      headers: { authorization: `Bearer ${secrets.cron}`, [APP_HEADER]: secrets.app },
      signal: AbortSignal.timeout(TICK_WAIT),
    });
    const brief = briefToShow(answer.ok ? await answer.json() : await answer.text()); // Read either way: an answer left unread keeps the server from stopping.
    if (brief) notify("Your morning brief", brief, "/assistant");
  } catch (err) {
    log(`Tick failed: ${reason(err)}`);
  } finally {
    ticking = false;
  }
}

const shown = new Set<Notification>(); // Held on to, or a click on one can be lost.

function notify(title: string, body: string, page?: string): void {
  // macOS can refuse an app that has no Apple developer signature; its own script runner may still show it.
  const byScript = () => mac && execFile("/usr/bin/osascript", osascriptArgs(title, body), (err) => err && log(`Notification failed: ${reason(err)}`));
  const note = new Notification({ title, body });
  note.on("click", () => void show(page));
  note.on("failed", (_event, why) => {
    log(`macOS refused a notification: ${why}`);
    byScript();
  });
  shown.add(note);
  note.show();
}

// The menu

function setOpenAtLogin(wanted: boolean): void {
  app.setLoginItemSettings({ openAtLogin: wanted });
  const { openAtLogin, status } = app.getLoginItemSettings();
  buildMenu();
  if (openAtLogin === wanted) return;
  log(`Open at Login was not changed: ${status}`);
  void ask({ type: "info", message: "macOS did not make that change", detail: `You can do it in System Settings, General, Login Items: add or remove ${TITLE} there.`, buttons: ["OK"] });
}

function buildMenu(): void {
  const line = { type: "separator" } as const;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: TITLE,
        submenu: [
          { role: "about" },
          line,
          { id: "open-at-login", label: "Open at Login", type: "checkbox", checked: mac && app.getLoginItemSettings().openAtLogin, enabled: mac, click: (item) => setOpenAtLogin(item.checked) },
          line,
          ...(mac ? ([{ role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, line] as const) : []),
          { role: "quit" },
        ],
      },
      {
        label: "File",
        submenu: [
          { id: "back-up", label: "Back Up Now", click: () => void backUpNow() },
          { id: "restore", label: "Restore from Backup…", click: () => void restoreFromBackup() },
          { label: "Show Backups", click: () => void shell.openPath(home.backups) },
          line,
          { role: "close" },
        ],
      },
      { role: "editMenu" },
      { label: "View", submenu: [{ role: "reload" }, line, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, line, { role: "togglefullscreen" }] },
      {
        label: "Go",
        submenu: [
          { id: "this-week", label: "This Week", click: () => void show("/") },
          { id: "assistant", label: "Assistant", accelerator: "CmdOrCtrl+J", click: () => void show("/assistant") },
          { id: "people", label: "People", click: () => void show("/people") },
          { id: "settings", label: "Settings", accelerator: "CmdOrCtrl+,", click: () => void show("/settings") },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

// The app's life

app.setPath("userData", home.window);
if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on("second-instance", () => void show());
  app.on("activate", () => void show());
  app.on("window-all-closed", () => {
    if (!mac) app.quit();
  });
  app.on("before-quit", (event) => {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    savePlace();
    void work
      .then(stopAll)
      .catch((err) => log(`Did not stop cleanly: ${reason(err)}`))
      .finally(() => app.exit(0));
  });
  process.on("unhandledRejection", (err) => log(`Unexpected: ${err instanceof Error ? err.stack : err}`));
  void app.whenReady().then(async () => {
    lockDown();
    buildMenu();
    // Shutting down the computer: ask for the moment it takes to close the database properly.
    powerMonitor.on("shutdown", (event?: Electron.Event) => {
      event?.preventDefault();
      app.quit();
    });
    await inTurn(startAll).then(
      () => {
        setTimeout(() => void tick(), FIRST_TICK);
        setInterval(() => void tick(), TICK);
        powerMonitor.on("resume", () => void tick());
      },
      (err) => cannotStart(err),
    );
  });
}
