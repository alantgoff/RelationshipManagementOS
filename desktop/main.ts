import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, powerMonitor, screen, session, shell, type MessageBoxOptions, type WebPreferences } from "electron";
import { EXTENSION, readHeader } from "./backup";
import { briefToShow } from "./brief";
import { Database, DATABASE } from "./database";
import { defaultRoot, logFile, logTo, openHome, openKey, Plain } from "./home";
import { backUp, backupDue, NotSaved, openRecords, restore, startOver, type RecordsOptions } from "./records";
import { APP_HEADER, AppServer, type ServerSecrets } from "./server";
import { opensOutside, placeOn, sameOrigin, waitingPage } from "./window";

/** The Mac app: starts the database and the server, shows them in one window, and stops both on quitting. */

const TITLE = "Relationship OS";
const mac = process.platform === "darwin";
const MOMENT = 700;
const FIRST_TICK = 30_000;
const TICK = 10 * 60_000;
const TICK_WAIT = 10 * 60_000; // A model on this computer may take minutes over the brief, and what was left waiting comes first.
/** How long quitting waits for a backup or a restore. Either can be cut short safely: the next start clears up. */
const QUIT_WAIT = 30_000;
/** With less than this left on the disk, that is the likeliest reason for a start to fail, whatever the error says. */
const HARDLY_ANY_ROOM = 100_000_000;
const SAFE: WebPreferences = { contextIsolation: true, sandbox: true, nodeIntegration: false };

process.umask(0o077); // Whatever the app writes is the owner's alone.
const home = openHome(defaultRoot());
const appLog = logFile(home, "app.log");
const log = logTo(appLog);
const placeFile = path.join(home.window, "place.json");
const inApp = (...parts: string[]) => path.join(process.resourcesPath, ...parts);
const postgresBin = inApp("postgres", "bin");
const newSecret = () => randomBytes(32).toString("hex");
const secrets: ServerSecrets = { app: newSecret(), cron: newSecret(), encryption: "" };
const database = new Database(postgresBin, home, logFile(home, "database.log"));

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

const records = (): RecordsOptions => ({ home, database: DATABASE, migrations: inApp("migrations"), keyFile: home.key, key: secrets.encryption, app: app.getVersion(), say, log });

// Starting and stopping

async function startAll(): Promise<void> {
  say(`Starting ${TITLE}…`);
  try {
    doing = "looking for your records";
    secrets.encryption = openKey(home);
    doing = "starting its database";
    await database.start();
    await openUp();
  } finally {
    doneWaiting();
  }
}

/** The rest of a start, once the database is running. */
async function openUp(): Promise<void> {
  doing = "opening your records";
  await openRecords(database.connect, records());
  await startServer();
  await show("/");
}

async function startServer(): Promise<void> {
  doing = "starting its server";
  secrets.encryption = openKey(home); // A restore brings the key its messages were written with.
  server = await AppServer.start({
    keeper: inApp("app", "keeper.js"),
    entry: inApp("server", "server.js"),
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

function hardlyAnyRoom(): boolean {
  try {
    const { bavail, bsize } = statfsSync(home.root);
    return bavail * bsize < HARDLY_ANY_ROOM;
  } catch {
    return false;
  }
}

async function cannotStart(err: unknown): Promise<void> {
  log(`Could not start, ${doing}: ${err instanceof Error ? (err.stack ?? err.message) : err}`);
  if (quitting) return;
  const full = hardlyAnyRoom() ? "There is hardly any room left on the disk. Make some, then open this app again. " : "";
  const why = err instanceof Plain ? err.message : `${full}It stopped while ${doing}: ${reason(err)}`;
  await stopAll().catch((e) => log(`Did not stop cleanly: ${reason(e)}`));
  const choice = await ask({ type: "error", message: `${TITLE} could not start`, detail: `${why}\n\nIf this keeps happening, you can go back to a backup. The log is in ${home.logs}.`, buttons: ["Quit", "Restore from Backup…", "Show Log"] });
  if (choice === 1) {
    const file = await pickBackup(`Nothing is lost: ${SET_ASIDE}`);
    return file ? restoreAnyway(file) : cannotStart(err);
  }
  if (choice === 2) await shell.openPath(home.logs);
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
  waiting = new BrowserWindow({ width: 380, height: 120, frame: false, resizable: false, closable: false, webPreferences: SAFE });
  waiting.on("closed", () => (waiting = null));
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

function savePlace(): void {
  try {
    if (win) writeFileSync(placeFile, JSON.stringify(win.getNormalBounds()));
  } catch (err) {
    log(`Did not save the window's place: ${reason(err)}`); // A full disk must not keep the app from closing.
  }
}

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

/** What a failed backup says about the records. A backup reads all of them, so it is often the first to meet damage, which Postgres gives these two codes. */
const afterFailing = (err: unknown): string =>
  ["XX001", "XX002"].includes((err as { code?: string }).code ?? "")
    ? "Part of your records is damaged. To go back to a backup, choose Restore from Backup in the File menu."
    : "Your records are not affected.";

async function backUpNow(): Promise<void> {
  if (!server) return;
  try {
    const file = await makeBackup("by hand");
    log(`Backed up to ${file}`);
    const choice = await ask({ type: "info", message: "Backed up", detail: path.basename(file), buttons: ["OK", "Show"] });
    if (choice === 1) shell.showItemInFolder(file);
  } catch (err) {
    log(`Backup failed: ${reason(err)}`);
    await ask({ type: "error", message: "The backup did not work", detail: `${reason(err)}\n\n${afterFailing(err)}`, buttons: ["OK"] });
  }
}

const SET_ASIDE = `what you have now is kept as it is, in a folder of its own in ${home.root}.`;

/** Asks for a backup and whether to go back to it; `now` says what becomes of what is there. */
async function pickBackup(now: string): Promise<string | null> {
  const picked = await dialog.showOpenDialog(...(parent() as [BrowserWindow]), { defaultPath: home.backups, filters: [{ name: "Backups", extensions: [EXTENSION] }], properties: ["openFile"] });
  const file = picked.filePaths[0];
  if (!file) return null;
  try {
    const { createdAt } = await readHeader(file, inApp("migrations"));
    const from = new Date(createdAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
    const go = await ask({
      type: "warning",
      message: "Go back to this backup?",
      detail: `Your records will be as they were on ${from}. ${now}`,
      buttons: ["Restore", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    return go === 0 ? file : null;
  } catch (err) {
    await notRestored(err);
    return null;
  }
}

async function notRestored(err: unknown): Promise<void> {
  log(`Restore failed: ${reason(err)}`);
  await ask({ type: "error", message: "The backup was not restored", detail: `${reason(err)}\n\nNothing was changed.`, buttons: ["OK"] });
}

async function restoreFromBackup(): Promise<void> {
  if (!server) return;
  const file = await pickBackup("What you have now is backed up first, so you can undo this the same way.");
  if (!file) return;
  let restored = false;
  try {
    await inTurn(async () => {
      win?.hide();
      say("Restoring your records…");
      await stopServer();
      try {
        await restore(file, database.connect, records());
        restored = true;
        log(`Restored ${file}`);
      } finally {
        await openUp();
        doneWaiting();
      }
    });
  } catch (err) {
    if (!server) return cannotStart(err);
    if (restored) return log(`After a restore: ${reason(err)}`);
    if (!(err instanceof NotSaved)) return notRestored(err);
    log(`Nothing was restored, because what is there could not be backed up: ${reason(err)}`);
    const go = await ask({
      type: "warning",
      message: "What you have now could not be backed up",
      detail: `${reason(err)}\n\nSo nothing has been restored yet. If you restore anyway, ${SET_ASIDE}`,
      buttons: ["Restore Anyway", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    if (go === 0) await restoreAnyway(file);
  }
}

/** For records that cannot be opened or backed up: they are set aside, whole, and the backup starts afresh. */
const restoreAnyway = (file: string): Promise<void> =>
  inTurn(async () => {
    win?.hide();
    say("Restoring your records…");
    await stopAll();
    try {
      log(`What was there is in ${await startOver(file, postgresBin, records())}`);
      log(`Restored ${file}`);
    } catch (err) {
      doneWaiting();
      await notRestored(err);
    }
    await startAll();
  }).catch(cannotStart);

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
        if (toldOfBackup || !win?.isVisible()) return; // Said in the window, as notifications can be off.
        toldOfBackup = true;
        void ask({ type: "warning", message: "Today's backup did not work", detail: `${reason(err)}\n\n${afterFailing(err)}`, buttons: ["OK"] });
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
  const note = new Notification({ title, body });
  note.on("click", () => void show(page));
  note.on("failed", (_event, why) => log(`macOS did not show a notification: ${why}`)); // The owner may have said no; the brief is in Assistant either way.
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
    void Promise.race([work, sleep(QUIT_WAIT)])
      .then(stopAll)
      .catch((err) => log(`Did not stop cleanly: ${reason(err)}`))
      .finally(() => app.exit(0));
  });
  // postgres-js throws out of turn when its database goes away. Left alone, Electron stops everything to show the owner the code.
  for (const event of ["unhandledRejection", "uncaughtException"]) process.on(event, (err) => log(`Unexpected: ${err instanceof Error ? err.stack : err}`));
  void app.whenReady().then(async () => {
    lockDown();
    buildMenu();
    // Shutting down the computer: ask for the moment it takes to close the database properly.
    powerMonitor.on("shutdown", (event?: Electron.Event) => {
      event?.preventDefault();
      app.quit();
    });
    await inTurn(startAll).catch(cannotStart);
    // The first notification only makes macOS ask whether the app may show them, so it must not be the first brief.
    if (server && !existsSync(placeFile)) notify(`${TITLE} is ready`, "Your morning brief will come like this, on weekdays.");
    setTimeout(() => void tick(), FIRST_TICK);
    setInterval(() => void tick(), TICK);
    powerMonitor.on("resume", () => void tick());
  });
}
