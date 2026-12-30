import { NextRequest, type NextFetchEvent } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import proxy, { config } from "@/proxy";
import { APP_HEADER, isFromApp } from "@/server/local-only";
import { APP_HEADER as SENT } from "../../desktop/server";

/** Only the Mac app's own window may talk to its server (spec 0010, LA-11). */

afterEach(() => vi.unstubAllEnvs());

describe("isFromApp", () => {
  it("accepts the launch's secret and nothing else", () => {
    expect(isFromApp("s3cret", "s3cret")).toBe(true);
    for (const header of [null, "", "s3cre", "s3cret ", "S3CRET", "é"]) expect(isFromApp(header, "s3cret"), String(header)).toBe(false);
  });

  it("asks nothing where no secret is set", () => {
    for (const secret of [undefined, ""]) expect(isFromApp(null, secret)).toBe(true);
  });

  it("looks for the header the app sends", () => {
    expect(SENT).toBe(APP_HEADER);
  });
});

describe("proxy", () => {
  const ask = async (headers: Record<string, string>) => {
    const answer = await proxy(new NextRequest("http://127.0.0.1:37770/people", { headers: { host: "127.0.0.1:37770", ...headers } }), {} as NextFetchEvent);
    return answer?.status;
  };

  it("refuses a request without the secret, even from this computer", async () => {
    vi.stubEnv("RMOS_APP_SECRET", "s3cret");
    expect(await ask({})).toBe(403);
    expect(await ask({ [APP_HEADER]: "guess" })).toBe(403);
    expect(await ask({ [APP_HEADER]: "s3cret" })).toBe(200);
  });

  it("still refuses another host name when the secret is right", async () => {
    vi.stubEnv("RMOS_APP_SECRET", "s3cret");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_DEV_AUTH", "1");
    expect(await ask({ [APP_HEADER]: "s3cret", host: "evil.com" })).toBe(403);
  });

  it("changes nothing where no secret is set", async () => {
    expect(await ask({})).toBe(200);
  });

  it("runs for everything that can hold records, whatever the path ends in", () => {
    const runs = (path: string) => config.matcher.some((m) => new RegExp(`^${m}$`).test(path));
    for (const path of ["/", "/people", "/people/x.css", "/people.rsc", "/x.json", "/api/export", "/api/export.csv", "/_next/data/x/people.json", "/_next/image"]) expect(runs(path), path).toBe(true);
    expect(runs("/_next/static/chunks/app.js")).toBe(false);
  });
});
