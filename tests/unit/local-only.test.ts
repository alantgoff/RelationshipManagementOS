import { describe, expect, it } from "vitest";
import { isLocalHost } from "@/server/local-only";

describe("isLocalHost", () => {
  it("accepts this computer's own names, with or without a port", () => {
    for (const host of ["localhost", "localhost:3777", "127.0.0.1:3777", "[::1]:3777", "LOCALHOST:1"]) expect(isLocalHost(host), host).toBe(true);
  });

  it("refuses any other name, including ones that only look local", () => {
    for (const host of [null, "", "evil.com", "evil.com:3777", "localhost.evil.com", "evil-localhost", "127.0.0.1.evil.com", "192.168.1.5:3777"]) {
      expect(isLocalHost(host), String(host)).toBe(false);
    }
  });
});
