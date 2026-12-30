import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { packager } from "@electron/packager";
import { build } from "esbuild";

/**
 * Assembles the app for this computer: `node build.mjs <folder to put it in>`.
 * scripts/mac-app.sh runs it in a scratch copy of the tracked files, with both
 * packages' dependencies installed there, so nothing local can end up inside.
 */
const NAME = "Relationship OS";
const BUNDLE_ID = "com.relationshipos.app";
const mac = process.platform === "darwin";
const here = import.meta.dirname;
const root = path.dirname(here);
const out = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Say where to put the app: node build.mjs <folder>");
const require = createRequire(import.meta.url);
const pkg = require("./package.json");
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(path.join(out, ".stage-"));

function webApp() {
  const env = { ...process.env, RMOS_DESKTOP: "1", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "", CLERK_SECRET_KEY: "" };
  execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], { cwd: root, env, stdio: "inherit" });
}

/** Lib folders come with two or three copies of the same file under different names; one real file and links to it do the same job. */
function linkCopies(dir) {
  const seen = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).sort((a, b) => b.name.length - a.name.length)) {
    const file = path.join(dir, entry.name);
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (seen.has(hash)) {
      rmSync(file);
      symlinkSync(seen.get(hash), file);
    } else seen.set(hash, entry.name);
  }
}

function icon() {
  const png = path.join(here, "icon.png");
  if (!mac) return png;
  const set = path.join(stage, "icon.iconset");
  mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, suffix] of [[1, ""], [2, "@2x"]]) {
      const px = String(size * scale);
      execFileSync("sips", ["-z", px, px, png, "--out", path.join(set, `icon_${size}x${size}${suffix}.png`)], { stdio: "ignore" });
    }
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", path.join(stage, "icon.icns")]);
  return path.join(stage, "icon.icns");
}

async function shell() {
  const dir = path.join(stage, "app");
  await build({
    entryPoints: [path.join(here, "main.ts"), path.join(here, "keeper.ts")],
    outdir: dir,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    logLevel: "warning",
  });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkg.name, productName: NAME, version: pkg.version, main: "main.js" }));
  const [made] = await packager({
    dir,
    out: stage,
    name: NAME,
    platform: process.platform,
    arch: process.arch,
    electronVersion: pkg.devDependencies.electron,
    appBundleId: BUNDLE_ID,
    appCategoryType: "public.app-category.productivity",
    icon: icon(),
    asar: false,
    prune: false,
    quiet: true,
  });
  return mac ? path.join(made, `${NAME}.app`) : made;
}

/** The server, the migrations and Postgres, beside the shell. */
function fill(resources) {
  // Links inside these folders are relative; copying them as they are keeps them working wherever the app is put.
  const copy = (from, to) => cpSync(from, path.join(resources, to), { recursive: true, verbatimSymlinks: true });
  copy(path.join(root, ".next/standalone"), "server");
  copy(path.join(root, ".next/static"), "server/.next/static");
  if (existsSync(path.join(root, "public"))) copy(path.join(root, "public"), "server/public");
  // Next brings its image resizer along; the app shows no images, and it is most of the size.
  for (const unused of ["@img", "sharp"]) rmSync(path.join(resources, "server/node_modules", unused), { recursive: true, force: true });
  copy(path.join(root, "src/db/migrations"), "migrations");
  const postgres = path.dirname(path.dirname(require.resolve(`@embedded-postgres/${process.platform}-${process.arch}`)));
  copy(path.join(postgres, "native"), "postgres");
  linkCopies(path.join(resources, "postgres/lib"));
}

webApp();
const made = await shell();
const resources = path.join(made, mac ? "Contents/Resources" : "resources");
fill(resources);
const stray = readdirSync(resources, { recursive: true }).filter((f) => /(^|\/)\.env/.test(f));
if (stray.length) throw new Error(`settings files got into the app: ${stray.join(", ")}`);
if (mac) {
  // A signature of its own, with no account behind it: Apple silicon runs nothing unsigned.
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", made], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", made], { stdio: "inherit" });
}
const final = path.join(out, path.basename(made));
rmSync(final, { recursive: true, force: true });
renameSync(made, final);
rmSync(stage, { recursive: true, force: true });
console.log(final);
