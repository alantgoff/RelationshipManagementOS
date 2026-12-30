import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { modelSettings } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { requireUserId } from "@/server/auth";
import { isLocalHost } from "@/server/local-only";
import { UserError } from "@/server/user-error";
import { chat, LlmError, parseToolArguments, providersFromEnv, type ChatMessage, type ChatRequest, type ChatResult, type ProviderConfig } from "./llm";

/**
 * Which model answers (spec 0010 section 1): the one the owner connected, and
 * only that one, so their records go only where they said; otherwise the
 * environment's (`LLM_*`).
 */

export type Connection = Pick<ProviderConfig, "baseUrl" | "model" | "apiKey">;

/** Models that think count it against the output limit, and a reply cut off mid-thought is no reply. */
const THINKING_ROOM = 6_000;

const asProvider = (c: Connection): ProviderConfig => ({ ...c, name: "primary", thinkingRoom: THINKING_ROOM });

export async function savedConnection(userId: string): Promise<Connection | null> {
  const [row] = await getDb().select().from(modelSettings).where(eq(modelSettings.userId, userId));
  return row ? { baseUrl: row.baseUrl, model: row.model, apiKey: row.apiKeyEnc ? decrypt(row.apiKeyEnc) : "" } : null;
}

/** The agent's model calls. Runs as the owner whose model it is. */
export async function ownerChat(req: ChatRequest): Promise<ChatResult> {
  const saved = await savedConnection(await requireUserId());
  return chat(req, saved ? [asProvider(saved)] : providersFromEnv());
}

/* ───────────── Connecting one ───────────── */

/** On this computer: no key needed, nothing leaves, and the first answer waits for the model to load. */
export const isLocalModel = (baseUrl: string): boolean => isLocalHost(new URL(baseUrl).host);

const hostOf = (baseUrl: string) => new URL(baseUrl).host;

/** What went wrong with a provider, in words for the owner. */
function providerWords(status: number | null, detail: string, c: { baseUrl: string; model?: string }): string {
  const host = hostOf(c.baseUrl);
  if (status === 401 || status === 403) return `${host} refused that key. Check that you copied all of it.`;
  if (status === 402 || status === 429) return `${host} says that account is out of credit or over its limit.`;
  if (c.model && (status === 404 || /model.{0,80}(not found|does not exist|not exist)/i.test(detail))) return `${host} has no model called ${c.model} for that key.`;
  if (status === 404) return `Nothing answers at that address on ${host}. Check the address.`;
  if (/tool|function/i.test(detail) && status === 400) return `${c.model} can't use tools, which the assistant needs. Pick another model.`;
  if (status === null) return isLocalModel(c.baseUrl) ? `Nothing is answering at ${host}. Is it running on this computer?` : `Couldn't reach ${host}. Check the address and your connection.`;
  return `${host} answered with an error (${status}). Try again, or pick another model.`;
}

export interface ModelChoice {
  id: string;
  /** The provider's own name for it, when it gives one. */
  name?: string;
}

/** Models that don't hold a conversation: they would only fail the check. */
const NOT_CHAT = /embed|whisper|tts|audio|speech|transcri|image|dall-e|sora|realtime|live|moderation|rerank/i;

/** The models a key can use, newest first. */
export async function listModels({ baseUrl, apiKey }: Omit<Connection, "model">): Promise<ModelChoice[]> {
  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`${baseUrl}/models`, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(15_000) });
    if (res.ok) ({ data } = (await res.json()) as { data?: unknown });
  } catch {
    throw new UserError(providerWords(null, "", { baseUrl }));
  }
  if (!res.ok) throw new UserError(providerWords(res.status, "", { baseUrl }));
  const rows = (Array.isArray(data) ? data : []) as { id?: unknown; name?: unknown; display_name?: unknown; created?: unknown; created_at?: unknown }[];
  const at = (r: (typeof rows)[number]) => (typeof r.created === "number" ? r.created * 1000 : typeof r.created_at === "string" ? Date.parse(r.created_at) || 0 : 0);
  return rows
    .filter((r) => typeof r.id === "string" && !NOT_CHAT.test(r.id))
    .sort((a, b) => at(b) - at(a))
    .map((r) => {
      const name = r.display_name ?? r.name;
      return { id: r.id as string, ...(typeof name === "string" && name !== r.id ? { name } : {}) };
    });
}

/**
 * Text a model on this computer must read past to reach the question: about as
 * much as the assistant sends in a turn. Set to read only a little (a common
 * default there), it drops the start without a word and answers nonsense.
 */
const LONG_READ = Array.from({ length: 700 }, (_, i) => `Line ${i + 1} is only here to be read past.`).join("\n");
const CHECK_TOOL = {
  type: "function" as const,
  function: {
    name: "report_word",
    description: "Report the word you were given.",
    parameters: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
  },
};

/** Prove a model can do the assistant's job with one real call: read its input whole, and use a tool. Throws a UserError that says why not. */
export async function checkModel(c: Connection): Promise<void> {
  const local = isLocalModel(c.baseUrl);
  const word = `w${randomBytes(3).toString("hex")}`;
  const messages: ChatMessage[] = [
    { role: "user", content: `The word is ${word}. Remember it.` },
    { role: "assistant", content: "I will." },
    { role: "user", content: `${local ? `${LONG_READ}\n\n` : ""}Now call report_word with the word I gave you at the start.` },
  ];
  let res: ChatResult;
  try {
    res = await chat({ messages, tools: [CHECK_TOOL], maxTokens: 500, timeoutMs: local ? 180_000 : 45_000 }, [asProvider(c)]);
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    throw new UserError(/timed out/.test(err.message) ? `${c.model} took too long to answer. Try again, or pick a faster model.` : providerWords(err.status, err.message, c));
  }
  const call = res.message.tool_calls?.find((t) => t.function.name === CHECK_TOOL.function.name);
  if (!call) throw new UserError(`${c.model} answered, but didn't use the tool it was asked to, which the assistant needs. Pick another model.`);
  if (String(parseToolArguments(call)?.word ?? "").toLowerCase().includes(word)) return;
  throw new UserError(
    local
      ? `${c.model} lost the start of a long message. Give it a longer context (32k or more) in the app that runs it, then connect again.`
      : `${c.model} didn't follow a simple request. Pick another model.`,
  );
}
