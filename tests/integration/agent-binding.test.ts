import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BINDING_CODE_TTL_MS, createBindingCode, redeemBindingCode } from "@/agent/binding";
import { getDb } from "@/db/client";
import { bindingFailures, channelBindings } from "@/db/schema";
import { actAs, resetDb, teardownDb } from "./helpers";
import { THURSDAY_11AM_NY } from "./agent-harness";

/**
 * A binding code names exactly one account: createBindingCode never hands out
 * a code another owner holds live (under the binding advisory lock), and
 * redeemBindingCode binds nobody, and counts a failure, if two live codes ever
 * match. Expired codes don't count either way.
 */

// randomInt plays back forced values first, then falls back to the real one.
const rng = vi.hoisted(() => ({ forced: [] as number[], calls: 0 }));
vi.mock("node:crypto", async () => {
  const actual = await vi.importActual<typeof import("node:crypto")>("node:crypto");
  const randomInt = ((...args: Parameters<typeof actual.randomInt>) => {
    rng.calls++;
    const next = rng.forced.shift();
    if (next !== undefined) return next;
    return (actual.randomInt as (...a: unknown[]) => unknown)(...args);
  }) as typeof actual.randomInt;
  return { ...actual, default: { ...actual, randomInt }, randomInt };
});

const A = "owner-bind-a";
const B = "owner-bind-b";
const C = "owner-bind-c";
const NOW = THURSDAY_11AM_NY;
const phone = (k: number) => `+1555007${String(k).padStart(4, "0")}`;

function force(...values: number[]): void {
  rng.forced = [...values];
  rng.calls = 0;
}

const binding = async (userId: string) => (await getDb().select().from(channelBindings).where(eq(channelBindings.userId, userId)))[0];
const failures = async () => getDb().select().from(bindingFailures);

beforeEach(async () => {
  actAs(A);
  await resetDb();
  force();
});

afterAll(async () => {
  await teardownDb();
});

describe("redeemBindingCode with two live codes sharing a hash", () => {
  async function twoOwnersOneHash(): Promise<{ code: string; hash: string }> {
    const { code } = await createBindingCode(A, "test", NOW);
    await createBindingCode(B, "test", NOW);
    const hash = (await binding(A)).pendingCodeHash!;
    await getDb().update(channelBindings).set({ pendingCodeHash: hash }).where(eq(channelBindings.userId, B));
    return { code, hash };
  }

  it("binds neither owner and records one binding failure", async () => {
    const { code, hash } = await twoOwnersOneHash();
    const rows = await getDb().select().from(channelBindings).orderBy(asc(channelBindings.userId));
    expect(rows.map((r) => [r.userId, r.pendingCodeHash])).toEqual([
      [A, hash],
      [B, hash],
    ]);

    expect(await redeemBindingCode(code, phone(1), NOW)).toBeNull();

    const fails = await failures();
    expect(fails).toHaveLength(1);
    expect(fails[0].createdAt.toISOString()).toBe(NOW.toISOString());
    for (const userId of [A, B]) {
      const b = await binding(userId);
      expect(b.phone, userId).toBeNull();
      expect(b.verifiedAt, userId).toBeNull();
      // Nothing was consumed: the ambiguous code is still pending for both.
      expect(b.pendingCodeHash, userId).toBe(hash);
    }
  });

  it("refuses every time while both stay live, counting each attempt", async () => {
    const { code } = await twoOwnersOneHash();
    expect(await redeemBindingCode(code, phone(1), NOW)).toBeNull();
    expect(await redeemBindingCode(code, phone(2), NOW)).toBeNull();
    expect(await redeemBindingCode(code, phone(1), new Date(NOW.getTime() + 60_000))).toBeNull();
    expect(await failures()).toHaveLength(3);
    expect((await binding(A)).verifiedAt).toBeNull();
    expect((await binding(B)).verifiedAt).toBeNull();
  });

  it("redeem works normally again once one owner has a fresh code", async () => {
    const { code } = await twoOwnersOneHash();
    expect(await redeemBindingCode(code, phone(1), NOW)).toBeNull();

    const fresh = await createBindingCode(B, "test", NOW);
    expect(fresh.code).not.toBe(code);
    expect((await binding(B)).pendingCodeHash).not.toBe((await binding(A)).pendingCodeHash);

    expect(await redeemBindingCode(code, phone(1), NOW)).toBe(A);
    expect(await redeemBindingCode(fresh.code, phone(2), NOW)).toBe(B);
    expect(await binding(A)).toMatchObject({ phone: phone(1), pendingCodeHash: null, codeExpiresAt: null });
    expect((await binding(A)).verifiedAt?.toISOString()).toBe(NOW.toISOString());
    expect(await binding(B)).toMatchObject({ phone: phone(2), pendingCodeHash: null, codeExpiresAt: null });
    expect(await failures()).toHaveLength(1);
  });

  it("another owner's expired copy of the hash doesn't block redeeming the live one", async () => {
    const { code } = await createBindingCode(B, "test", NOW);
    const hash = (await binding(B)).pendingCodeHash!;
    await createBindingCode(A, "test", NOW);
    await getDb()
      .update(channelBindings)
      .set({ pendingCodeHash: hash, codeExpiresAt: new Date(NOW.getTime() - 1_000) })
      .where(eq(channelBindings.userId, A));

    expect(await redeemBindingCode(code, phone(3), NOW)).toBe(B);
    expect((await binding(B)).phone).toBe(phone(3));
    const a = await binding(A);
    expect(a.phone).toBeNull();
    expect(a.verifiedAt).toBeNull();
    expect(await failures()).toHaveLength(0);
  });
});

describe("createBindingCode never hands out another owner's live code", () => {
  it("regenerates past a collision with another owner's live code", async () => {
    force(123456);
    const a = await createBindingCode(A, "test", NOW);
    expect(a.code).toBe("123456");

    force(123456, 654321);
    const b = await createBindingCode(B, "test", NOW);
    expect(b.code).toBe("654321");
    expect(rng.calls).toBe(2);
    expect(b.expiresAt.toISOString()).toBe(new Date(NOW.getTime() + BINDING_CODE_TTL_MS).toISOString());

    const [ra, rb] = [await binding(A), await binding(B)];
    expect(ra.pendingCodeHash).not.toBeNull();
    expect(rb.pendingCodeHash).not.toBeNull();
    expect(rb.pendingCodeHash).not.toBe(ra.pendingCodeHash);

    // Each code names exactly its owner.
    expect(await redeemBindingCode("123456", phone(1), NOW)).toBe(A);
    expect(await redeemBindingCode("654321", phone(2), NOW)).toBe(B);
    expect(await failures()).toHaveLength(0);
  });

  it("pads small values to six digits and still checks them for collisions", async () => {
    force(42);
    expect((await createBindingCode(A, "test", NOW)).code).toBe("000042");
    force(42, 7);
    expect((await createBindingCode(B, "test", NOW)).code).toBe("000007");
    expect(rng.calls).toBe(2);
    expect(await redeemBindingCode("000042", phone(1), NOW)).toBe(A);
    expect(await redeemBindingCode("000007", phone(2), NOW)).toBe(B);
  });

  it("keeps regenerating past several taken codes", async () => {
    force(111111);
    await createBindingCode(A, "test", NOW);
    force(222222);
    await createBindingCode(B, "test", NOW);

    force(111111, 222222, 111111, 333333);
    expect((await createBindingCode(C, "test", NOW)).code).toBe("333333");
    expect(rng.calls).toBe(4);
    expect(await redeemBindingCode("111111", phone(1), NOW)).toBe(A);
    expect(await redeemBindingCode("222222", phone(2), NOW)).toBe(B);
    expect(await redeemBindingCode("333333", phone(3), NOW)).toBe(C);
  });

  it("an owner's own live code is no collision when they regenerate", async () => {
    force(555555);
    await createBindingCode(A, "test", NOW);
    force(555555);
    const again = await createBindingCode(A, "test", new Date(NOW.getTime() + 60_000));
    expect(again.code).toBe("555555");
    expect(rng.calls).toBe(1);
    expect(again.expiresAt.toISOString()).toBe(new Date(NOW.getTime() + 60_000 + BINDING_CODE_TTL_MS).toISOString());
    expect(await getDb().select().from(channelBindings)).toHaveLength(1);
  });

  it("another owner's expired code doesn't block reusing it, and the reused code binds the new owner", async () => {
    const earlier = new Date(NOW.getTime() - BINDING_CODE_TTL_MS - 60_000);
    force(777777);
    const old = await createBindingCode(A, "test", earlier);
    expect(old.code).toBe("777777");
    expect(old.expiresAt.getTime()).toBeLessThan(NOW.getTime());

    force(777777);
    const b = await createBindingCode(B, "test", NOW);
    expect(b.code).toBe("777777");
    expect(rng.calls).toBe(1);
    expect((await binding(B)).pendingCodeHash).toBe((await binding(A)).pendingCodeHash);

    expect(await redeemBindingCode("777777", phone(4), NOW)).toBe(B);
    expect((await binding(B)).phone).toBe(phone(4));
    expect((await binding(A)).verifiedAt).toBeNull();
    expect(await failures()).toHaveLength(0);
  });

  it("a code that expires exactly now counts as expired, not live", async () => {
    const earlier = new Date(NOW.getTime() - BINDING_CODE_TTL_MS);
    force(888888);
    await createBindingCode(A, "test", earlier);
    force(888888);
    expect((await createBindingCode(B, "test", NOW)).code).toBe("888888");
    expect(rng.calls).toBe(1);
  });

  it("gives up after 51 taken codes instead of handing one out, leaving nothing behind", async () => {
    force(246810);
    await createBindingCode(A, "test", NOW);
    force(...Array<number>(60).fill(246810));
    await expect(createBindingCode(B, "test", NOW)).rejects.toThrow(/free binding code/);
    expect(rng.calls).toBe(51);
    expect(await binding(B)).toBeUndefined();
    expect(await redeemBindingCode("246810", phone(1), NOW)).toBe(A);
  });

  it("concurrent creates for two owners are serialized: the second sees the first's code as taken", async () => {
    force(135791, 135791, 975313);
    const [a, b] = await Promise.all([createBindingCode(A, "test", NOW), createBindingCode(B, "test", NOW)]);
    expect(new Set([a.code, b.code])).toEqual(new Set(["135791", "975313"]));
    expect(rng.calls).toBe(3);
    const rows = await getDb().select().from(channelBindings);
    expect(new Set(rows.map((r) => r.pendingCodeHash)).size).toBe(2);
    expect(await redeemBindingCode(a.code, phone(1), NOW)).toBe(A);
    expect(await redeemBindingCode(b.code, phone(2), NOW)).toBe(B);
  });

  it("a code another owner held live is free again once that owner redeemed it", async () => {
    force(314159);
    await createBindingCode(A, "test", NOW);
    expect(await redeemBindingCode("314159", phone(1), NOW)).toBe(A);

    force(314159);
    expect((await createBindingCode(B, "test", NOW)).code).toBe("314159");
    expect(rng.calls).toBe(1);
    expect(await redeemBindingCode("314159", phone(2), NOW)).toBe(B);
    expect((await binding(A)).phone).toBe(phone(1));
  });
});
