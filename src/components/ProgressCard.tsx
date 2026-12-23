"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { acknowledgeLevel, setShowAllFeatures, unlockNextLevel } from "@/server/actions/progress";
import { act } from "@/lib/act";

export interface ProgressCardProps {
  level: number;
  maxLevel: number;
  levelName: string;
  next: {
    number: number;
    name: string;
    tagline: string;
    ready: boolean;
    goals: { label: string; current: number; target: number; done: boolean; href: string }[];
  } | null;
  justUnlocked: { number: number; name: string; whatsNew: string[] } | null;
  /** The owner's own numbers, for the unlock note. */
  recap: string | null;
}

/**
 * The guided ramp on the home screen (spec 0003): progress toward the next
 * level, the Unlock moment, and what's new once unlocked.
 */
export function ProgressCard({ level, maxLevel, levelName, next, justUnlocked, recap }: ProgressCardProps) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<unknown>) =>
    start(async () => {
      setError(null);
      try {
        await fn();
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong");
      }
    });

  if (justUnlocked) {
    return (
      <section className="card grid gap-2 border-foreground/30" aria-labelledby="whats-new" data-testid="whats-new">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">Level {justUnlocked.number} unlocked</p>
        <h2 id="whats-new" className="text-base font-semibold">{justUnlocked.name}</h2>
        {recap && <p className="text-xs text-muted">{recap}</p>}
        <ul className="grid gap-1 text-sm">
          {justUnlocked.whatsNew.map((line) => (
            <li key={line} className="flex gap-2"><span aria-hidden="true">+</span><span>{line}</span></li>
          ))}
        </ul>
        <div>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={() => run(() => act(acknowledgeLevel))}>Got it</button>
        </div>
      </section>
    );
  }
  if (!next) return null;

  const done = next.goals.reduce((n, g) => n + g.current, 0);
  const total = next.goals.reduce((n, g) => n + g.target, 0);
  return (
    <section className="card grid gap-3" aria-labelledby="progress" data-testid="progress-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="progress" className="text-sm font-semibold">
          Level {level} of {maxLevel} · {levelName}
        </h2>
        <span className="text-xs text-muted">Next: {next.name}</span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-background"
        role="progressbar"
        aria-label={`Progress toward ${next.name}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <div className="h-full rounded-full bg-foreground transition-all" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
      </div>
      {next.ready ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <strong>{next.name}</strong> is ready. {next.tagline}
          </p>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={() => run(() => act(unlockNextLevel))}>
            {pending ? "Unlocking…" : `Unlock ${next.name}`}
          </button>
        </div>
      ) : (
        <ul className="grid gap-1 text-sm" aria-label="Goals">
          {next.goals.map((g) => (
            <li key={g.label} className="flex items-center justify-between gap-2">
              <span className={g.done ? "text-muted line-through" : ""}>
                {g.done && <span aria-hidden="true">✓ </span>}
                {g.label}
              </span>
              <span className="flex shrink-0 items-center gap-3 text-xs text-muted">
                {!g.done && <Link href={g.href} className="underline hover:text-foreground">Do it</Link>}
                <span className="tabular-nums">{g.current}/{g.target}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <p className="text-xs text-muted">
        {next.ready ? "" : `Unlocks ${next.name}: ${next.tagline} `}
        <button type="button" className="underline hover:text-foreground" disabled={pending} onClick={() => run(() => act(setShowAllFeatures, true))}>
          Skip ahead and show everything
        </button>
      </p>
    </section>
  );
}
