/**
 * Vercel's build command. A production deploy applies pending migrations first,
 * so new code never meets an old schema. Previews skip them: a branch must not
 * change the live database. A failed migration fails the build.
 */
import { execSync } from "node:child_process";

const run = (command: string) => execSync(command, { stdio: "inherit" });

if (process.env.VERCEL_ENV === "production") run("npm run db:migrate");
run("npm run build");
