import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { modelSettings } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { requireUserId } from "@/server/auth";
import { isLocalHost } from "@/server/local-only";
import { UserError } from "@/server/user-error";
import { chat, LlmError, parseToolArguments, providersFromEnv, repeatCalls, withoutKey, type ChatMessage, type ChatRequest, type ChatResult, type ProviderConfig } from "./llm";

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

let lastLocal: Promise<unknown> = Promise.resolve();

/**
 * The agent's model calls. Runs as the owner whose model it is. A model on this
 * computer usually answers one request at a time, so each waits here for the
 * one before: a call's time starts when its turn comes, not in the queue.
 */
export async function ownerChat(req: ChatRequest): Promise<ChatResult> {
  const saved = await savedConnection(await requireUserId());
  if (!saved || !isLocalModel(saved.baseUrl)) return chat(req, saved ? [asProvider(saved)] : providersFromEnv());
  const answer = lastLocal.then(() => chat(req, [asProvider(saved)]));
  lastLocal = answer.catch(() => {});
  return answer;
}

/* ───────────── Connecting one ───────────── */

/** On this computer: no key needed, nothing leaves, and the first answer waits for the model to load. */
export const isLocalModel = (baseUrl: string): boolean => isLocalHost(new URL(baseUrl).host);

const hostOf = (baseUrl: string) => new URL(baseUrl).host;

const LONGER_CONTEXT = "Give it a longer context (32k or more) in the app that runs it, then connect again.";

const refusedKey = (status: number | null, detail: string) =>
  status === 401 || status === 403 || /api[ _-]?key.{0,30}(not valid|invalid|incorrect)|(invalid|incorrect).{0,20}api[ _-]?key/i.test(detail);

/**
 * What went wrong with a provider, in words for the owner. What it said comes
 * before its status: the same number means different things to different providers.
 */
function providerWords(status: number | null, detail: string, c: { baseUrl: string; model?: string }): string {
  const host = hostOf(c.baseUrl);
  const model = c.model ?? "That model";
  if (status === null) return isLocalModel(c.baseUrl) ? `Nothing is answering at ${host}. Is it running on this computer?` : `Couldn't reach ${host}. Check the address and your connection.`;
  if (status >= 300 && status < 400) return `${host} passes requests on to another address. Enter that one instead, so your records go only where you say.`;
  if (/context.{0,12}(length|size|window)|larger context/i.test(detail)) return `${model} can't read enough at once. ${LONGER_CONTEXT}`;
  if (refusedKey(status, detail)) return `${host} refused that key. Check that you copied all of it.`;
  if (status === 402 || status === 429) return `${host} says that account is out of credit or over its limit.`;
  if (/not a chat model|v1\/(responses|completions)\b/i.test(detail)) return `${model} isn't made for conversations like this. Pick another model.`;
  if (/support.{0,20}(tool|function)/i.test(detail) || (status === 400 && /tool|function/i.test(detail))) return `${model} can't use tools, which the assistant needs. Pick another model.`;
  if (c.model && (status === 404 || /model.{0,80}(not found|does not exist|not exist)/i.test(detail))) return `${host} has no model called ${c.model} for that key.`;
  if (status === 404) return `Nothing answers at that address on ${host}. Check the address.`;
  if (status === 200) return `${host} answered, but not the way a model does. Check the address: it usually ends in /v1.`;
  const said = /"message"\s*:\s*"((?:[^"\\]|\\.)+)/.exec(detail)?.[1].replace(/\\n/g, " ").replace(/\\(.)/g, "$1").slice(0, 160);
  return `${host} answered with an error (${status}).${said ? ` It says: ${said}` : ""} Try again, or pick another model.`;
}

export interface ModelChoice {
  id: string;
  /** The provider's own name for it, when it gives one. */
  name?: string;
}

/** Models that don't hold a conversation: they would only fail the check. */
const NOT_CHAT = /embed|whisper|tts|audio|speech|transcri|image|dall-e|sora|realtime|live|moderation|rerank/i;

/** The models a key can use, newest first. With none to show, `problem` says why, and the name can be typed. */
export async function listModels({ baseUrl, apiKey }: Omit<Connection, "model">): Promise<{ models: ModelChoice[]; problem?: string }> {
  let status: number;
  let body: string;
  try {
    const res = await fetch(`${baseUrl}/models`, {
      // Anthropic lists its models only for a request that names the version of its API.
      headers: { "anthropic-version": "2023-06-01", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
    body = withoutKey(await res.text(), apiKey);
  } catch {
    throw new UserError(providerWords(null, "", { baseUrl }));
  }
  const problem = providerWords(status, body, { baseUrl });
  if ((status >= 300 && status < 400) || status === 402 || status === 429 || refusedKey(status, body)) throw new UserError(problem);
  const data = status === 200 ? listed(body) : null;
  if (!data) return { models: [], problem };
  const rows = data as { id?: unknown; name?: unknown; display_name?: unknown; created?: unknown; created_at?: unknown }[];
  const at = (r: (typeof rows)[number]) => (typeof r.created === "number" ? r.created * 1000 : typeof r.created_at === "string" ? Date.parse(r.created_at) || 0 : 0);
  const models = rows
    .filter((r) => typeof r?.id === "string" && !NOT_CHAT.test(r.id))
    .sort((a, b) => at(b) - at(a))
    .map((r) => {
      const name = r.display_name ?? r.name;
      return { id: r.id as string, ...(typeof name === "string" && name !== r.id ? { name } : {}) };
    });
  return { models };
}

/** The rows of a list of models: most providers wrap them in `data`, some don't. */
function listed(body: string): unknown[] | null {
  try {
    const json = JSON.parse(body) as { data?: unknown } | unknown[] | null;
    const rows = Array.isArray(json) ? json : json?.data;
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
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

/**
 * Prove a model can do the assistant's job with a real exchange: read its input
 * whole, use a tool, and go on once told the result (some refuse to unless their
 * reasoning is sent back). Throws a UserError that says why not.
 */
export async function checkModel(c: Connection): Promise<void> {
  const local = isLocalModel(c.baseUrl);
  const word = `w${randomBytes(3).toString("hex")}`;
  const messages: ChatMessage[] = [
    { role: "user", content: `The word is ${word}. Remember it.` },
    { role: "assistant", content: "I will." },
    { role: "user", content: `${local ? `${LONG_READ}\n\n` : ""}Now call report_word with the word I gave you at the start.` },
  ];
  const ask = async (all: ChatMessage[]): Promise<ChatMessage> => {
    try {
      return (await chat({ messages: all, tools: [CHECK_TOOL], maxTokens: 500, timeoutMs: local ? 180_000 : 45_000 }, [asProvider(c)])).message;
    } catch (err) {
      if (!(err instanceof LlmError)) throw err;
      throw new UserError(/timed out/.test(err.message) ? `${c.model} took too long to answer. Try again, or pick a faster model.` : providerWords(err.status, err.message, c));
    }
  };
  const said = await ask(messages);
  const call = said.tool_calls?.find((t) => t.function.name === CHECK_TOOL.function.name);
  if (!call) throw new UserError(`${c.model} answered, but didn't use the tool it was asked to, which the assistant needs. Pick another model.`);
  if (!String(parseToolArguments(call)?.word ?? "").toLowerCase().includes(word)) {
    throw new UserError(local ? `${c.model} lost the start of a long message. ${LONGER_CONTEXT}` : `${c.model} didn't follow a simple request. Pick another model.`);
  }
  const id = call.id || "call_1";
  await ask([...messages, repeatCalls(said, null, [{ ...call, id }]), { role: "tool", tool_call_id: id, name: CHECK_TOOL.function.name, content: "Reported. Say done." }]);
}
