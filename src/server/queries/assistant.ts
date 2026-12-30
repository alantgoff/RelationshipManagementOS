import { and, eq, inArray } from "drizzle-orm";
import { providersFromEnv } from "@/agent/llm";
import { getAgentPrefs, recentMessages } from "@/agent/store";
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
        .select({ id: pendingActions.id, to: people.fullName, channel: pendingActions.channel, status: pendingActions.status })
        .from(pendingActions)
        .innerJoin(people, eq(people.id, pendingActions.personId))
        .where(and(eq(pendingActions.userId, userId), inArray(pendingActions.id, draftIds)))
    : [];
  const waiting = rows.find((m) => m.waiting && m.provider === appChannel.name);
  const today = localDate(now, timezone);
  const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const dayOf = (at: Date) => {
    const day = localDate(at, timezone);
    return day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : dayName(day);
  };
  return {
    messages: rows.map((m) => ({
      id: m.id,
      from: m.direction === "in" ? "you" : "assistant",
      kind: m.kind,
      body: readable(m.body),
      day: dayOf(m.createdAt),
      time: clock.format(m.createdAt),
      byPhone: m.provider !== appChannel.name,
      undelivered: m.direction === "out" && m.error !== null,
      draft: drafts.find((d) => d.id === m.refId),
    })),
    waiting: waiting !== undefined,
    stalled: waiting !== undefined && now.getTime() - waiting.createdAt.getTime() > STALE_READY_MS,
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
