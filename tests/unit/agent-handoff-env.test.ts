import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultAgentDeps, drainHandOffFromEnv } from "@/agent/runtime";
import type { ChannelAdapter } from "@/channels/types";

/**
 * The HTTP hand-off to this app's drain route: which base URL it trusts, what
 * it sends, and that only a 202 from the route counts as handed off. A
 * redirect (deployment protection, a login page) is never success, and the
 * bearer secret never follows one.
 */

const SECRET = "cron-secret-123";
const BYPASS = "bypass-secret-456";

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

function stubFetch(status = 202): FetchMock {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function lastCall(fetchMock: FetchMock): { url: string; init: RequestInit; headers: Headers } {
  expect(fetchMock).toHaveBeenCalledOnce();
  const [input, init] = fetchMock.mock.calls[0];
  return { url: String(input), init: init ?? {}, headers: new Headers(init?.headers) };
}

const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("drainHandOffFromEnv: when there is no hand-off", () => {
  it("returns undefined without CRON_SECRET, even with every base URL set", () => {
    const fetchMock = stubFetch();
    const urls = { APP_URL: "https://rmos.example.com", VERCEL_PROJECT_PRODUCTION_URL: "rmos.vercel.app", VERCEL_URL: "rmos-abc.vercel.app" };
    expect(drainHandOffFromEnv(env(urls))).toBeUndefined();
    expect(drainHandOffFromEnv(env({ ...urls, VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS }))).toBeUndefined();
    expect(drainHandOffFromEnv(env({ ...urls, CRON_SECRET: "" }))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns undefined with a secret but no usable base URL", () => {
    const fetchMock = stubFetch();
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET }))).toBeUndefined();
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, APP_URL: "", VERCEL_PROJECT_PRODUCTION_URL: "" }))).toBeUndefined();
    // A bypass secret alone names no host.
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS }))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a malformed base URL means no hand-off (logged once), never a throw that would break every webhook", () => {
    const fetchMock = stubFetch();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // No scheme, a non-http scheme, garbage.
    for (const APP_URL of ["rmos.example.com", "ftp://rmos.example.com", "http://", "https://exa mple.com"]) {
      errors.mockClear();
      expect(() => drainHandOffFromEnv(env({ CRON_SECRET: SECRET, APP_URL })), APP_URL).not.toThrow();
      expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, APP_URL })), APP_URL).toBeUndefined();
      expect(errors, APP_URL).toHaveBeenCalledOnce();
      expect(String(errors.mock.calls[0]?.join(" ")), APP_URL).toContain("APP_URL");
    }
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, VERCEL_PROJECT_PRODUCTION_URL: "rmos .vercel.app" }))).toBeUndefined();
    // The webhook, tick and drain routes all build their deps this way.
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("APP_URL", "rmos.example.com");
    const deps = defaultAgentDeps({ name: "test" } as ChannelAdapter);
    expect(deps.handOff).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("never uses a bare per-deployment VERCEL_URL without the protection bypass secret", () => {
    const fetchMock = stubFetch();
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, VERCEL_URL: "rmos-abc.vercel.app" }))).toBeUndefined();
    expect(drainHandOffFromEnv(env({ CRON_SECRET: SECRET, VERCEL_URL: "rmos-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: "" }))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("drainHandOffFromEnv: which base URL", () => {
  it("prefers APP_URL over the production domain and the deployment URL", async () => {
    const fetchMock = stubFetch();
    const handOff = drainHandOffFromEnv(
      env({
        CRON_SECRET: SECRET,
        APP_URL: "https://rmos.example.com",
        VERCEL_PROJECT_PRODUCTION_URL: "rmos.vercel.app",
        VERCEL_URL: "rmos-abc.vercel.app",
        VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS,
      }),
    );
    expect(handOff).toBeTypeOf("function");
    await handOff!("owner-1");
    expect(lastCall(fetchMock).url).toBe("https://rmos.example.com/api/cron/drain");
  });

  it("APP_URL alone: posts there with no protection bypass header", async () => {
    const fetchMock = stubFetch();
    await drainHandOffFromEnv(env({ CRON_SECRET: SECRET, APP_URL: "https://rmos.example.com/" }))!("owner-1");
    const { url, headers } = lastCall(fetchMock);
    expect(url).toBe("https://rmos.example.com/api/cron/drain");
    expect(headers.has("x-vercel-protection-bypass")).toBe(false);
  });

  it("falls back to https:// plus VERCEL_PROJECT_PRODUCTION_URL when APP_URL is unset or empty", async () => {
    for (const appUrl of [undefined, ""]) {
      const fetchMock = stubFetch();
      const vars: Record<string, string> = { CRON_SECRET: SECRET, VERCEL_PROJECT_PRODUCTION_URL: "rmos.vercel.app", VERCEL_URL: "rmos-abc.vercel.app" };
      if (appUrl !== undefined) vars.APP_URL = appUrl;
      const handOff = drainHandOffFromEnv(env(vars));
      expect(handOff, `APP_URL=${String(appUrl)}`).toBeTypeOf("function");
      await handOff!("owner-1");
      const { url, headers } = lastCall(fetchMock);
      expect(url).toBe("https://rmos.vercel.app/api/cron/drain");
      expect(headers.has("x-vercel-protection-bypass")).toBe(false);
    }
  });

  it("prefers the production domain over the deployment URL even when a bypass secret is set", async () => {
    const fetchMock = stubFetch();
    await drainHandOffFromEnv(
      env({ CRON_SECRET: SECRET, VERCEL_PROJECT_PRODUCTION_URL: "rmos.vercel.app", VERCEL_URL: "rmos-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS }),
    )!("owner-1");
    expect(lastCall(fetchMock).url).toBe("https://rmos.vercel.app/api/cron/drain");
  });

  it("uses https:// plus VERCEL_URL only with the bypass secret, and sends it as x-vercel-protection-bypass", async () => {
    const fetchMock = stubFetch();
    const handOff = drainHandOffFromEnv(env({ CRON_SECRET: SECRET, VERCEL_URL: "rmos-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS }));
    expect(handOff).toBeTypeOf("function");
    await handOff!("owner-1");
    const { url, headers } = lastCall(fetchMock);
    expect(url).toBe("https://rmos-abc.vercel.app/api/cron/drain");
    expect(headers.get("x-vercel-protection-bypass")).toBe(BYPASS);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });

  it("reads process.env by default", async () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("APP_URL", "https://default.example.com");
    expect(drainHandOffFromEnv()).toBeUndefined();

    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "");
    const fetchMock = stubFetch();
    await drainHandOffFromEnv()!("owner-1");
    const { url, headers } = lastCall(fetchMock);
    expect(url).toBe("https://default.example.com/api/cron/drain");
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });
});

describe("drainHandOffFromEnv: the request", () => {
  const appEnv = env({ CRON_SECRET: SECRET, APP_URL: "https://rmos.example.com" });

  it("POSTs JSON {userId} with the bearer secret and refuses to follow redirects", async () => {
    const fetchMock = stubFetch();
    await drainHandOffFromEnv(appEnv)!("user_2abcDEF");
    const { url, init, headers } = lastCall(fetchMock);
    expect(url).toBe("https://rmos.example.com/api/cron/drain");
    expect(init.method).toBe("POST");
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ userId: "user_2abcDEF" });
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("each call posts that owner's id", async () => {
    const fetchMock = stubFetch();
    const handOff = drainHandOffFromEnv(appEnv)!;
    await handOff("owner-a");
    await handOff("owner-b");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ userId: "owner-a" }, { userId: "owner-b" }]);
  });

  it("resolves only on 202 Accepted", async () => {
    stubFetch(202);
    await expect(drainHandOffFromEnv(appEnv)!("owner-1")).resolves.toBeUndefined();
  });

  it.each([200, 204, 302, 307, 401, 404, 500])("rejects on %i (a redirect or login page is never success)", async (status) => {
    const fetchMock = stubFetch(status);
    await expect(drainHandOffFromEnv(appEnv)!("owner-1")).rejects.toThrow(String(status));
    // Exactly one attempt: a redirect is not followed and nothing is retried.
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects when the request itself fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(drainHandOffFromEnv(appEnv)!("owner-1")).rejects.toThrow(/fetch failed/);
  });
});
