/**
 * LLM gateway for the live agent. Speaks the OpenAI-compatible Chat
 * Completions protocol, which Tinker sampling, OpenRouter, DeepInfra, vLLM,
 * SGLang and mlx-lm all expose. Providers are configured by environment:
 *
 *   LLM_PRIMARY_BASE_URL / LLM_PRIMARY_API_KEY / LLM_PRIMARY_MODEL
 *   LLM_FALLBACK_BASE_URL / LLM_FALLBACK_API_KEY / LLM_FALLBACK_MODEL
 *
 * The primary serves the fine-tuned adapter; the fallback serves the base
 * model. On a transient failure (network, timeout, 408/409/429/5xx) the
 * gateway retries once on the primary, then fails over. Client errors (other
 * 4xx) are not retried: they mean the request itself is wrong.
 */

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** OpenAI-compatible multimodal content part (used for images). */
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: Role;
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** What a model thought on its way to a tool call, under whichever name its provider uses. */
  reasoning_content?: string | null;
  reasoning?: string | null;
  reasoning_details?: unknown;
  /** Which provider said it. Never sent. */
  by?: ChatResult["provider"];
}

const THOUGHTS = ["reasoning_details", "reasoning_content", "reasoning"] as const;

/** A model's tool calls as the next call must repeat them: with its own reasoning, which some providers insist on. */
export function repeatCalls(said: ChatMessage, content: string | null, calls: ToolCall[]): ChatMessage {
  const own = THOUGHTS.find((k) => said[k]);
  return { role: "assistant", content, tool_calls: calls, by: said.by, ...(own ? { [own]: said[own] } : {}) };
}

/** What a repeated message carries of the model's reasoning, as text. */
export const thoughtOf = (m: ChatMessage): string => {
  const own = THOUGHTS.find((k) => m[k]);
  return own ? JSON.stringify(m[own]) : "";
};

/** Lets go of a message's reasoning. Where it is plain text a mark stays, for providers that refuse a call without any. */
export function dropThought(m: ChatMessage): void {
  delete m.reasoning_details;
  for (const k of ["reasoning_content", "reasoning"] as const) if (m[k]) m[k] = "…";
}

/** A message as this provider gets it: another one's reasoning is not for it, and a strict one refuses fields it doesn't know. */
const sentTo = (p: ProviderConfig, m: ChatMessage) =>
  Object.fromEntries(Object.entries(m).filter(([k]) => k !== "by" && (m.by === p.name || !(THOUGHTS as readonly string[]).includes(k))));

/** A reply's text; a few providers send it in parts, with the model's thinking in others. */
export const textOf = (m: ChatMessage): string => (typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(""));

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  /** "none" makes the model answer in text even though tools are declared. */
  toolChoice?: "auto" | "none";
  /** Overall budget for the call, including retries and failover. */
  timeoutMs?: number;
  /** Ends the call early, when its answer is no longer wanted. */
  signal?: AbortSignal;
}

export interface ChatResult {
  message: ChatMessage;
  finishReason: string | null;
  provider: "primary" | "fallback";
  model: string;
  latencyMs: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export interface ProviderConfig {
  name: "primary" | "fallback";
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Provider-specific request fields, e.g. {"chat_template_kwargs":{"enable_thinking":false}}. */
  extraBody?: Record<string, unknown>;
  /** Added to every output limit, for models that count their thinking against it. */
  thinkingRoom?: number;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/** Nothing to call: the owner has connected no model and the environment names none. */
class NoModelError extends LlmError {}

/** Why the model didn't answer, in words for the owner, to start a sentence with. */
export function whyNoAnswer(err: unknown): string {
  if (err instanceof NoModelError) return "No model is connected yet";
  const status = err instanceof LlmError ? err.status : null;
  if (status === 401 || status === 403) return "My model's provider refused its key";
  if (status === 402 || status === 429) return "My model's account is out of credit or over its limit";
  return "I can't reach my model right now";
}

/**
 * Providers from environment. `group` "LLM" reads LLM_PRIMARY_* and
 * LLM_FALLBACK_*; "VISION" reads VISION_PRIMARY_* / VISION_FALLBACK_*.
 * Each may set *_EXTRA_BODY to a JSON object merged into every request
 * (for example to turn off a hybrid model's thinking mode).
 */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env, group = "LLM"): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  for (const name of ["primary", "fallback"] as const) {
    const prefix = `${group}_${name.toUpperCase()}_`;
    const baseUrl = env[`${prefix}BASE_URL`];
    const model = env[`${prefix}MODEL`];
    if (!baseUrl || !model) continue;
    let extraBody: Record<string, unknown> | undefined;
    const rawExtra = env[`${prefix}EXTRA_BODY`];
    if (rawExtra) {
      try {
        const parsed: unknown = JSON.parse(rawExtra);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) extraBody = parsed as Record<string, unknown>;
      } catch {
        console.warn(`[llm] ignoring ${prefix}EXTRA_BODY: not valid JSON`);
      }
    }
    out.push({ name, baseUrl, model, apiKey: env[`${prefix}API_KEY`] ?? "", ...(extraBody ? { extraBody } : {}) });
  }
  return out;
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
/** Longest a single primary attempt may take when a fallback is configured. */
export const PRIMARY_ATTEMPT_CAP_MS = 30_000;

/** Request settings some models refuse: a temperature, the older name for the output limit, or thinking before they use a tool here. */
type Refusable = "temperature" | "max_tokens" | "reasoning_effort";
/** What each model has refused, learned from its own answer and kept while the app runs. */
const refused = new Map<string, Set<Refusable>>();

/** The setting a refusal is about, if it is one we can do without and haven't already dropped. */
function refusedSetting(status: number, text: string, dropped: Set<Refusable>): Refusable | null {
  if (status !== 400 && status !== 422) return null;
  if (/max_completion_tokens/.test(text) && !dropped.has("max_tokens")) return "max_tokens";
  if (/temperature/i.test(text) && !dropped.has("temperature")) return "temperature";
  if (/reasoning_effort/.test(text) && !dropped.has("reasoning_effort")) return "reasoning_effort";
  return null;
}

/** A provider's words without the key it was sent: some repeat it, and errors are logged. */
export const withoutKey = (text: string, key: string): string => (key.length < 8 ? text : text.replaceAll(key, "[key]"));

/** One request to a provider, asked again without a setting the model refuses. */
async function post(p: ProviderConfig, req: ChatRequest, signal: AbortSignal): Promise<Response> {
  const known = `${p.baseUrl} ${p.model}`;
  for (;;) {
    const dropped = refused.get(known) ?? new Set();
    const res = await fetch(`${p.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: p.model,
        messages: req.messages.map((m) => sentTo(p, m)),
        ...(req.tools?.length ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto", ...(dropped.has("reasoning_effort") ? { reasoning_effort: "none" } : {}) } : {}),
        ...(dropped.has("temperature") ? {} : { temperature: req.temperature ?? 0.3 }),
        [dropped.has("max_tokens") ? "max_completion_tokens" : "max_tokens"]: (req.maxTokens ?? 2048) + (p.thinkingRoom ?? 0),
        ...p.extraBody,
      }),
      // Followed, a redirect would carry the owner's records to an address nobody chose.
      redirect: "manual",
      signal,
    });
    if (res.ok) return res;
    const body = await res.text().catch(() => "");
    const setting = refusedSetting(res.status, body, dropped);
    if (!setting) throw new LlmError(`${p.name}: HTTP ${res.status} ${withoutKey(body, p.apiKey).slice(0, 500)}`, res.status, RETRYABLE.has(res.status));
    refused.set(known, new Set([...dropped, setting]));
  }
}

async function callProvider(p: ProviderConfig, req: ChatRequest, timeoutMs: number): Promise<ChatResult> {
  const started = Date.now();
  let res: Response;
  let json: {
    model?: string;
    choices?: { message?: ChatMessage; finish_reason?: string | null }[];
    usage?: ChatResult["usage"];
  };
  try {
    const cutOff = AbortSignal.timeout(Math.max(1, timeoutMs));
    res = await post(p, req, req.signal ? AbortSignal.any([cutOff, req.signal]) : cutOff);
    json = await res.json();
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (req.signal?.aborted) throw new LlmError(`${p.name}: called off`, null, false);
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new LlmError(`${p.name}: ${timedOut ? `timed out after ${timeoutMs}ms` : err instanceof Error ? err.message : "network error"}`, null, !timedOut);
  }
  const choice = json.choices?.[0];
  if (!choice?.message) throw new LlmError(`${p.name}: response had no choices`, res.status, true);
  return {
    message: { ...choice.message, content: choice.message.content ?? null, by: p.name },
    finishReason: choice.finish_reason ?? null,
    provider: p.name,
    model: json.model ?? p.model,
    latencyMs: Date.now() - started,
    usage: json.usage,
  };
}

/**
 * One chat turn with retry and failover (HA-9). Each attempt has its own
 * deadline inside the overall budget. When a fallback is configured, a
 * primary attempt may use at most 60% of the remaining time (capped at
 * PRIMARY_ATTEMPT_CAP_MS), so a hung or erroring primary still leaves time
 * for the fallback. Any primary failure moves on to the fallback; only fast,
 * transient errors are retried on the same provider.
 */
export async function chat(req: ChatRequest, providers: ProviderConfig[] = providersFromEnv()): Promise<ChatResult> {
  if (providers.length === 0) {
    throw new NoModelError("No LLM provider configured (set LLM_PRIMARY_BASE_URL and LLM_PRIMARY_MODEL)", null, false);
  }
  const deadline = Date.now() + (req.timeoutMs ?? 60_000);
  const errors: LlmError[] = [];
  for (const [i, p] of providers.entries()) {
    const hasNext = i < providers.length - 1;
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 50) break;
      const budget = hasNext ? Math.min(PRIMARY_ATTEMPT_CAP_MS, Math.floor(remaining * 0.6)) : remaining;
      try {
        return await callProvider(p, req, budget);
      } catch (err) {
        const e = err instanceof LlmError ? err : new LlmError(String(err), null, true);
        errors.push(e);
        // Retry the same provider only for fast transient failures; anything else goes to the next provider.
        if (!e.retryable || deadline - Date.now() < 2_000) break;
      }
    }
    if (deadline - Date.now() <= 50 || req.signal?.aborted) break;
  }
  const last = errors.at(-1) ?? new LlmError("LLM call ran out of time before any provider answered", null, true);
  throw new LlmError(errors.length > 1 ? errors.map((e) => e.message).join(" | ") : last.message, last.status, last.retryable);
}

/** Parse a tool call's JSON arguments; returns null when the model emitted invalid JSON. */
export function parseToolArguments(call: ToolCall): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(call.function.arguments || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
