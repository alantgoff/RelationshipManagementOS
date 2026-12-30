import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

/**
 * Runs the app's server in a process of its own. If the app goes without
 * quitting (it crashed, or was forced to quit), this stops the database it left
 * running and goes too, so nothing is left behind.
 *
 * Started as: keeper.js <server.js> <command that stops the database...>
 */
const [server, stop, ...args] = process.argv.slice(2);

process.on("disconnect", () => {
  spawnSync(stop, args, { stdio: "inherit" });
  process.exit(0);
});

createRequire(server)(server);
