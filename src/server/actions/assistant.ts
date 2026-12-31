"use server";

import { after } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { appDeps, receiveInApp, settleInApp } from "@/agent/app";
import { checkModel, listModels, savedConnection } from "@/agent/model";
import { getDb } from "@/db/client";
import { modelSettings } from "@/db/schema";
import { encrypt, encryptionReady } from "@/lib/crypto";
import { onOwnComputer, requireUserId } from "@/server/auth";
import { isLocalHost } from "@/server/local-only";
import { getThread, type Thread } from "@/server/queries/assistant";
import { revalidateApp } from "@/server/revalidate";
import { UserError } from "@/server/user-error";
import { uuid } from "@/server/validation";

/** The Assistant page (spec 0010 section 1): saying something, settling a draft, and connecting a model. */

const words = z.string().trim().min(1, "Write something first").max(20_000, "That's too long to read in one go. Send it in parts.");

/** Say something to the assistant (POST /api/assistant). Comes back at once; the answer is worked out after, and read with GET. */
export async function say(raw: string, id?: string): Promise<Thread> {
  const userId = await requireUserId();
  const { answer } = await receiveInApp(appDeps(), userId, words.parse(raw), uuid.optional().parse(id));
  after(() => answer().catch((err) => console.error("[agent] answering in the app failed", err)));
  return getThread();
}

export async function settleDraft(id: string, how: "sent" | "skip"): Promise<Thread> {
  const userId = await requireUserId();
  uuid.parse(id);
  const done = await settleInApp(appDeps(), userId, id, how === "sent" ? "approve" : "reject");
  if (!done) throw new UserError("The assistant is in the middle of something. Try again in a moment.");
  revalidateApp();
  return getThread();
}

/* ───────────── Connecting a model ───────────── */

/** An address as people paste it, made into one to build on: a scheme, no trailing slash, and not the endpoint itself. */
const address = z
  .string()
  .trim()
  .min(1, "Enter the provider's address")
  .max(300)
  .transform((v, ctx) => {
    const refuse = (message: string) => {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    };
    const full = /^[a-z][a-z\d+.-]*:\/\//i.test(v) ? v : `${isLocalHost(v.split("/")[0]) ? "http" : "https"}://${v}`;
    if (!URL.canParse(full)) return refuse("That doesn't look like an address");
    const url = new URL(full);
    if (url.username || url.password || url.search) return refuse("Leave the key out of the address and paste it below");
    if (url.protocol !== "https:" && !isLocalHost(url.host)) return refuse("The address must start with https, or your key could be read on the way");
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  });
/** Keys are plain characters: anything else came along with a careless copy, and can't even be sent. */
const key = z.string().trim().max(500).regex(/^[!-~]*$/, "That key has a character that doesn't belong. Copy the whole key again.");
const provider = z.object({ baseUrl: address, apiKey: key.default("") });
const connection = provider.extend({ model: z.string().trim().min(1, "Pick a model").max(200) });

/**
 * Only on the owner's own computer: a hosted copy that called any address a
 * visitor named would let them reach whatever the server can.
 */
async function ownComputerOwner(): Promise<string> {
  const userId = await requireUserId();
  if (!onOwnComputer()) throw new UserError("This copy takes its model from the server's settings.");
  if (!encryptionReady()) throw new UserError("There is nowhere safe to keep a key: set RMOS_ENCRYPTION_KEY (32 bytes, base64) and start the app again.");
  return userId;
}

/** The key as typed, or the one already saved for the same address when the box was left empty. */
async function withSavedKey<T extends { baseUrl: string; apiKey: string }>(userId: string, c: T): Promise<T> {
  if (c.apiKey) return c;
  const saved = await savedConnection(userId);
  return saved?.baseUrl === c.baseUrl ? { ...c, apiKey: saved.apiKey } : c;
}

export async function findModels(raw: z.input<typeof provider>): ReturnType<typeof listModels> {
  const userId = await ownComputerOwner();
  return listModels(await withSavedKey(userId, provider.parse(raw)));
}

/** Save the model that answers from now on, once a real call to it has worked. */
export async function connectModel(raw: z.input<typeof connection>): Promise<void> {
  const userId = await ownComputerOwner();
  const c = await withSavedKey(userId, connection.parse(raw));
  await checkModel(c);
  const row = { baseUrl: c.baseUrl, model: c.model, apiKeyEnc: c.apiKey ? encrypt(c.apiKey) : null };
  await getDb()
    .insert(modelSettings)
    .values({ userId, ...row })
    .onConflictDoUpdate({ target: modelSettings.userId, set: { ...row, updatedAt: new Date() } });
  revalidateApp(["/assistant", "/settings"]);
}

/** Forget the model and its key. */
export async function disconnectModel(): Promise<void> {
  const userId = await requireUserId();
  await getDb().delete(modelSettings).where(eq(modelSettings.userId, userId));
  revalidateApp(["/assistant", "/settings"]);
}
