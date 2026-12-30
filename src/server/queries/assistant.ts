import { and, eq, inArray } from "drizzle-orm";
import { providersFromEnv } from "@/agent/llm";
import { getAgentPrefs, readBody, recentMessages } from "@/agent/store";
import { STALE_READY_MS } from "@/agent/tick";
import { appChannel } from "@/channels/app";
import { getDb } from "@/db/client";
import { modelSettings, pendingActions, people } from "@/db/schema";
import { addDays, dayWriter, localDate } from "@/lib/time";
import { onOwnComputer, requireUserId } from "@/server/auth";

/** What the Assistant page shows (spec 0010 section 1): the conversation, and which model answers. */

export interface ThreadMessage {
  id: string;
  from: "you" | "assistant";
  kind: string;
  body: string;
  /** The owner's local day and time, in words. */
  day: string;
  time: string;
  /** Said by text, not in the app. */
  byPhone: boolean;
  /** A text that never reached the owner's phone. */
  undelivered: boolean;
  draft?: { id: string; to: string; channel: string; status: string };
}

export interface Thread {
  messages: ThreadMessage[];
  /** Something written here is still waiting for its answer. */
  waiting: boolean;
  /** It has waited so long that whatever was answering it must be gone. */
  stalled: boolean;
  /** Older messages exist than the ones here. */
  more: boolean;
}

const THREAD_LENGTH = 100;
/** A command is marked done just before it runs, so for a moment its answer is still to come. */
const COMMAND_MS = 5_000;
/** On the owner's own computer, what was waiting before this process started has nobody working on it. */
const STARTED = new Date(Date.now() - process.uptime() * 1000);
const dayName = dayWriter({ weekday: "short", month: "short", day: "numeric" });

/** What someone forwarded by text is stored in tags for the model; the owner reads it as a note. */
const readable = (body: string) =>
  body.replace(/<attachment type="([^"]*)">\n?([\s\S]*?)\n?<\/attachment>/g, (_, type: string, text: string) => `[${type}] ${text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")}`);

export async function getThread(now = new Date()): Promise<Thread> {
  const userId = await requireUserId();
  const [{ timezone }, found] = await Promise.all([getAgentPrefs(userId), recentMessages(userId, THREAD_LENGTH + 1)]);
  const rows = found.slice(-THREAD_LENGTH);
  const draftIds = rows.flatMap((m) => (m.refId ? [m.refId] : []));
  const drafts = draftIds.length
    ? await getDb()
        .select({ id: pendingActions.id, to: people.fullName, channel: pendingActions.channel, status: pendingActions.status, bodyEnc: pendingActions.bodyEnc })
        .from(pendingActions)
        .innerJoin(people, eq(people.id, pendingActions.personId))
        .where(and(eq(pendingActions.userId, userId), inArray(pendingActions.id, draftIds)))
    : [];
  const inApp = rows.filter((m) => m.provider === appChannel.name);
  const waiting = inApp.find((m) => m.waiting);
  const last = inApp.at(-1);
  const answering = last?.direction === "in" && last.kind === "command" && last.answeredAt !== null && now.getTime() - last.answeredAt.getTime() < COMMAND_MS;
  const today = localDate(now, timezone);
  const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const dayOf = (at: Date) => {
    const day = localDate(at, timezone);
    return day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : dayName(day);
  };
  const messages: ThreadMessage[] = [];
  for (const m of rows) {
    const undelivered = m.direction === "out" && m.error !== null;
    const found = drafts.find((d) => d.id === m.refId);
    const before = messages.at(-1);
    if (found && before?.draft?.id === found.id) {
      // A long draft goes out by text in parts. Here it is one message, so copying it takes all of it.
      before.undelivered ||= undelivered;
      continue;
    }
    messages.push({
      id: m.id,
      from: m.direction === "in" ? "you" : "assistant",
      kind: m.kind,
      body: found ? readBody(found.bodyEnc, m.body) : readable(m.body),
      day: dayOf(m.createdAt),
      time: clock.format(m.createdAt),
      byPhone: m.provider !== appChannel.name,
      undelivered,
      ...(found ? { draft: { id: found.id, to: found.to, channel: found.channel, status: found.status } } : {}),
    });
  }
  return {
    messages,
    waiting: waiting !== undefined || answering,
    stalled: waiting !== undefined && (now.getTime() - waiting.createdAt.getTime() > STALE_READY_MS || (onOwnComputer() && waiting.createdAt < STARTED)),
    more: found.length > THREAD_LENGTH,
  };
}

export interface ModelStatus {
  /** The owner's own connection. The key itself is never sent to a page. */
  saved: { baseUrl: string; model: string; hasKey: boolean } | null;
  /** The environment's model, used when the owner has connected none. */
  fromEnv: string | null;
  /** Whether one can be connected here: only on the owner's own computer. */
  canConnect: boolean;
}

export async function getModelStatus(): Promise<ModelStatus> {
  const userId = await requireUserId();
  const [row] = await getDb().select().from(modelSettings).where(eq(modelSettings.userId, userId));
  return {
    saved: row ? { baseUrl: row.baseUrl, model: row.model, hasKey: row.apiKeyEnc !== null } : null,
    fromEnv: providersFromEnv()[0]?.model ?? null,
    canConnect: onOwnComputer(),
  };
}
