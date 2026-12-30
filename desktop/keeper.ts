import { createRequire } from "node:module";

/**
 * Runs the app's server in a process of its own, which goes when the app does,
 * also when the app crashed or was forced to quit.
 *
 * Started as: keeper.js <server.js>
 */
process.on("disconnect", () => process.exit(0));

createRequire(process.argv[2])(process.argv[2]);
