import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // In development Next prints every action with what it was given, which for connecting a model is the owner's key.
  logging: { serverFunctions: false },
  // No other site may show the app inside its own page and borrow the owner's clicks.
  headers: async () => [
    { source: "/:path*", headers: [{ key: "content-security-policy", value: "frame-ancestors 'none'" }, { key: "x-frame-options", value: "DENY" }] },
  ],
  // The Mac app carries only what the server needs to run (desktop/build.mjs). Hosted builds are left as they were.
  ...(process.env.RMOS_DESKTOP === "1" && {
    output: "standalone",
    outputFileTracingRoot: process.cwd(),
    experimental: { isrFlushToDisk: false }, // Writing pages into the app would break its signature.
  }),
};

export default nextConfig;
