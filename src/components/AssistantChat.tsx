"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { act, HAND_OVER, NoConnection } from "@/lib/act";
import { settleDraft } from "@/server/actions/assistant";
import type { Attempt } from "@/server/actions/attempt";
import type { Thread, ThreadMessage } from "@/server/queries/assistant";

const ASK_EVERY_MS = 1_000;
const EXAMPLES = ["Who needs me this week?", "Coffee with Priya today, send her the deck Friday", "Brief"];
const DRAFT_BY: Record<string, string> = { imessage: "a message", email: "an email", linkedin: "a LinkedIn message" };
const DRAFT_STATUS: Record<string, string> = { approved: "Sent", rejected: "Skipped", expired: "Expired" };

interface Outgoing {
  text: string;
  /** The same each time it is sent, so the server takes it in once. */
  id: string;
}

async function sayIt({ text, id }: Outgoing): Promise<Thread> {
  const res = await fetch("/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, id }) }).catch(() => {
    throw new NoConnection();
  });
  const said = (await res.json().catch(() => null)) as Attempt<Thread> | null;
  if (!said?.ok) throw new Error(said?.error ?? "Something went wrong. Try again.");
  return said.value;
}

/** Whether the end of the conversation is in view, so new messages may be followed. */
const atEnd = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;

/**
 * The conversation with the assistant (spec 0010 section 1). What the owner
 * writes is taken in at once and answered after, so while an answer is on its
 * way the page asks for the conversation again every second.
 */
export function AssistantChat({ initial }: { initial: Thread }) {
  const router = useRouter();
  const [thread, setThread] = useState(initial);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Not a transition: those finish together, and connecting a model on this page can take minutes.
  const [busy, setBusy] = useState(false);
  /** Something new arrived below while the owner was reading further up. */
  const [unseen, setUnseen] = useState(false);
  const following = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  /** What was sent and got no answer: it may have arrived all the same. */
  const unanswered = useRef<Outgoing | null>(null);
  /** Raised by everything the owner does here, so a slower answer to an earlier question is dropped. */
  const version = useRef(0);
  const { waiting } = thread;
  const latest = thread.messages.at(-1)?.id;

  const show = useCallback((next: Thread) => {
    setThread((now) => {
      if (!following.current && next.messages.at(-1)?.id !== now.messages.at(-1)?.id) setUnseen(true);
      return next;
    });
  }, []);
  const load = useCallback(async () => {
    const asked = version.current;
    const res = await fetch("/api/assistant", { cache: "no-store" }).catch(() => null);
    const next = res?.ok ? ((await res.json().catch(() => null)) as Thread | null) : null;
    if (next && asked === version.current) show(next);
  }, [show]);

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

  // What was answered may have changed the rest of the page, such as the menu.
  const wasWaiting = useRef(waiting);
  useEffect(() => {
    if (wasWaiting.current && !waiting) router.refresh();
    wasWaiting.current = waiting;
  }, [waiting, router]);

  useEffect(() => {
    const scrolled = () => {
      following.current = atEnd();
      if (following.current) setUnseen(false);
    };
    window.addEventListener("scroll", scrolled, { passive: true });
    // The brief, or a text from the phone, may have arrived while the owner was elsewhere. Back shows this page as it was left.
    void load();
    window.addEventListener("focus", load);
    return () => {
      window.removeEventListener("scroll", scrolled);
      window.removeEventListener("focus", load);
    };
  }, [load]);

  useEffect(() => {
    const handedOver = sessionStorage.getItem(HAND_OVER);
    if (!handedOver) return;
    sessionStorage.removeItem(HAND_OVER);
    setText(handedOver);
  }, []);

  // Newer browsers return a promise from this, which must not become an effect's clean-up.
  const toEnd = () => void end.current?.scrollIntoView({ block: "end" });
  useEffect(() => {
    if (following.current) toEnd();
  }, [latest, waiting]);

  const run = async (work: () => Promise<Thread>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      version.current++;
      show(next);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (busy || !text.trim()) return;
    // Emptied now and not once it is taken in, or what is typed meanwhile would go too.
    setText("");
    following.current = true;
    box.current?.focus();
    const outgoing = unanswered.current?.text === text ? unanswered.current : { text, id: crypto.randomUUID() };
    const taken = await run(() => sayIt(outgoing));
    unanswered.current = taken ? null : outgoing;
    if (taken) return;
    setText((typed) => (typed ? `${text}\n${typed}` : text));
    void load(); // It shows in the conversation if it did arrive.
  };
  const settle = async (id: string, how: "sent" | "skip") => {
    await run(() => act(settleDraft, id, how));
    // Its buttons are gone. Where there is a keyboard, it carries on from the box; on a phone that would only open one.
    if (matchMedia("(hover: hover)").matches) box.current?.focus();
  };

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="grid grid-cols-1 gap-3" role="log" aria-label="Conversation" data-testid="thread">
        {thread.more && <p className="text-center text-xs text-muted">Older messages are kept, but not shown.</p>}
        {thread.messages.map((m, i) => (
          <div key={m.id} className="grid grid-cols-1 gap-3">
            {m.day !== thread.messages[i - 1]?.day && <p className="text-center text-xs text-muted">{m.day}</p>}
            <Bubble m={m} timed={m.from !== thread.messages[i + 1]?.from || m.time !== thread.messages[i + 1]?.time} busy={busy} onSettle={(how) => settle(m.draft!.id, how)} />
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
          void send();
        }}
      >
        {unseen && <button type="button" className="btn w-fit justify-self-center" onClick={toEnd}>New message below</button>}
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="say">Message</label>
          <textarea
            id="say"
            ref={box}
            className="input max-h-48 resize-none [field-sizing:content]"
            rows={1}
            value={text}
            autoFocus
            placeholder="Tell it or ask it anything"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void send();
            }}
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>Send</button>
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
    <div className={`grid max-w-[85%] grid-cols-1 gap-1 ${mine ? "justify-self-end" : "justify-self-start"}`} data-testid={`from-${m.from}`}>
      {label && <p className="text-xs font-medium text-muted">{label}</p>}
      <p className={`whitespace-pre-wrap wrap-anywhere rounded-lg px-3 py-2 text-sm ${mine ? "bg-accent text-accent-foreground" : "border border-border bg-card"}`}>{m.body}</p>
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
