"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { act } from "@/lib/act";
import { say, settleDraft } from "@/server/actions/assistant";
import type { Thread, ThreadMessage } from "@/server/queries/assistant";

const ASK_EVERY_MS = 1_000;
const EXAMPLES = ["Who needs me this week?", "Coffee with Priya today, send her the deck Friday", "Brief"];
const DRAFT_BY: Record<string, string> = { imessage: "a message", email: "an email", linkedin: "a LinkedIn message" };
const DRAFT_STATUS: Record<string, string> = { approved: "Sent", rejected: "Skipped", expired: "Expired" };

/**
 * The conversation with the assistant (spec 0010 section 1). What the owner
 * writes is taken in at once and answered after, so while an answer is on its
 * way the page asks for the conversation again every second.
 */
export function AssistantChat({ initial, opening }: { initial: Thread; opening: string }) {
  const router = useRouter();
  const [thread, setThread] = useState(initial);
  const [text, setText] = useState(opening);
  const [error, setError] = useState<string | null>(null);
  const [sending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  const { waiting } = thread;

  const load = useCallback(async () => {
    const res = await fetch("/api/assistant", { cache: "no-store" }).catch(() => null);
    if (res?.ok) setThread((await res.json()) as Thread);
  }, []);

  // One request at a time: the next is set off by the answer to the last.
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer = setTimeout(async function ask() {
      await load();
      if (!stopped) timer = setTimeout(ask, ASK_EVERY_MS);
    }, ASK_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, load]);

  // The brief, or a text from the phone, may have arrived while the owner was elsewhere.
  useEffect(() => {
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  const latest = thread.messages.at(-1)?.id;
  useEffect(() => {
    // Newer browsers return a promise here, which must not become the effect's clean-up.
    void end.current?.scrollIntoView({ block: "end" });
  }, [latest, waiting]);

  const run = (work: () => Promise<Thread>) =>
    start(async () => {
      setError(null);
      try {
        setThread(await work());
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      }
    });
  const send = () => {
    if (sending || !text.trim()) return;
    run(async () => {
      const next = await act(say, text);
      setText("");
      return next;
    });
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-3" role="log" aria-label="Conversation" data-testid="thread">
        {thread.more && <p className="text-center text-xs text-muted">Older messages are kept, but not shown.</p>}
        {thread.messages.map((m, i) => (
          <div key={m.id} className="grid gap-3">
            {m.day !== thread.messages[i - 1]?.day && <p className="text-center text-xs text-muted">{m.day}</p>}
            <Bubble m={m} timed={m.from !== thread.messages[i + 1]?.from || m.time !== thread.messages[i + 1]?.time} busy={sending} onSettle={(how) => run(() => act(settleDraft, m.draft!.id, how))} />
          </div>
        ))}
        {thread.messages.length === 0 && !waiting && (
          <div className="grid gap-2">
            <p className="text-sm text-muted">Tell it what happened, or ask about anyone you know. Try one of these:</p>
            <div className="flex flex-wrap gap-2">
              {EXAMPLES.map((e) => <button key={e} type="button" className="btn text-left font-normal" onClick={() => setText(e)}>{e}</button>)}
            </div>
          </div>
        )}
        {waiting && <p className="text-sm text-muted" role="status">Working on it…</p>}
      </div>

      <form
        className="sticky bottom-0 grid gap-1 border-t border-border bg-background py-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="say">Message</label>
          <textarea
            id="say"
            className="input max-h-48 resize-none [field-sizing:content]"
            rows={1}
            value={text}
            maxLength={20_000}
            autoFocus
            placeholder="Tell it or ask it anything"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send();
            }}
          />
          <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()}>Send</button>
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
      <div ref={end} />
    </div>
  );
}

interface BubbleProps {
  m: ThreadMessage;
  /** Whether to give its time: once for several said together. */
  timed: boolean;
  busy: boolean;
  onSettle: (how: "sent" | "skip") => void;
}

function Bubble({ m, timed, busy, onSettle }: BubbleProps) {
  const mine = m.from === "you";
  const footer = [timed && m.time, m.byPhone && "by text", m.undelivered && "not delivered"].filter(Boolean).join(" · ");
  const label = m.draft ? `Draft: ${DRAFT_BY[m.draft.channel] ?? "a message"} to ${m.draft.to}` : m.kind === "brief" ? "Morning brief" : null;
  return (
    <div className={`grid max-w-[85%] gap-1 ${mine ? "justify-self-end" : "justify-self-start"}`} data-testid={`from-${m.from}`}>
      {label && <p className="text-xs font-medium text-muted">{label}</p>}
      <p className={`whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ${mine ? "bg-accent text-accent-foreground" : "border border-border bg-card"}`}>{m.body}</p>
      {m.draft && <DraftButtons draft={m.draft} body={m.body} busy={busy} onSettle={onSettle} />}
      {footer && <p className={`text-xs text-muted ${mine ? "text-right" : ""}`}>{footer}</p>}
    </div>
  );
}

function DraftButtons({ draft, body, busy, onSettle }: { draft: NonNullable<ThreadMessage["draft"]>; body: string; busy: boolean; onSettle: (how: "sent" | "skip") => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(body).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      {draft.status === "pending" ? (
        <>
          <button type="button" className="btn" disabled={busy} onClick={() => onSettle("sent")}>I sent it</button>
          <button type="button" className="btn" disabled={busy} onClick={() => onSettle("skip")}>Skip</button>
        </>
      ) : (
        <span className="text-xs text-muted">{DRAFT_STATUS[draft.status] ?? draft.status}</span>
      )}
    </div>
  );
}
