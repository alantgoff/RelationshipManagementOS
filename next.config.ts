import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Mac app carries only what the server needs to run (desktop/build.mjs). Hosted builds are left as they were.
  ...(process.env.RMOS_DESKTOP === "1" && { output: "standalone", outputFileTracingRoot: process.cwd() }),
};

export default nextConfig;
