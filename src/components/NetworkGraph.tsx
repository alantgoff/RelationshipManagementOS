"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { linksOf, networkOn, NODE_TYPES, type NodeType } from "@/domain/network";
import type { PlacedNetwork, PlacedNode } from "@/domain/network-layout";
import { drawNetwork, fitView, nodeAt, zoomAt, type GraphColors, type Scene, type View } from "./graph-canvas";

const TYPE_LABELS: Record<NodeType, string> = { person: "People", company: "Companies", deal: "Deals" };
const DOT: Record<NodeType, string> = { person: "bg-graph-person", company: "bg-graph-company", deal: "bg-graph-deal" };
/** How long Play takes from the first day to today. */
const PLAY_MS = 8000;
const OVERLAY = "rounded-lg border border-border bg-card/90 shadow-sm";

const dayLabel = (day: number) => new Date(day * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function readColors(el: Element): GraphColors {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { node: { person: v("--graph-person"), company: v("--graph-company"), deal: v("--graph-deal") }, link: v("--muted"), text: v("--foreground"), surface: v("--card") };
}

/** The knowledge graph (spec 0009 section 1). `today` is the last day of the time slider. */
export function NetworkGraph({ network, today }: { network: PlacedNetwork; today: number }) {
  const start = useMemo(() => network.nodes.reduce((min, n) => Math.min(min, n.day), today), [network, today]);
  const [day, setDay] = useState(today);
  const [playing, setPlaying] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<NodeType>>(new Set());
  const [query, setQuery] = useState("");
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const onDay = useMemo(() => networkOn(network, day), [network, day]);
  const shown = useMemo(() => networkOn(network, day, hidden), [network, day, hidden]);
  const byId = useMemo(() => new Map(shown.nodes.map((n) => [n.id, n])), [shown]);
  const chosen = selected ? (byId.get(selected) ?? null) : null;
  const words = query.trim().toLowerCase();
  const matches = useMemo(() => (words ? shown.nodes.filter((n) => n.label.toLowerCase().includes(words)).sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label)) : []), [shown, words]);

  const scene = useMemo((): Scene => {
    const focus = hovered && byId.has(hovered) ? hovered : (chosen?.id ?? null);
    if (focus) {
      const near = shown.links.flatMap((l) => (l.from === focus ? [l.to] : l.to === focus ? [l.from] : []));
      return { ...shown, focus, bright: new Set([focus, ...near]) };
    }
    return { ...shown, focus, bright: words ? new Set(matches.map((n) => n.id)) : null };
  }, [shown, byId, hovered, chosen, words, matches]);

  const canvas = useRef<HTMLCanvasElement>(null);
  /** Where the canvas is looking; null until the owner moves it, and the whole network is fitted. */
  const view = useRef<View | null>(null);
  const latest = useRef({ scene, all: network.nodes });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);

  const sizeOf = (el: HTMLCanvasElement) => ({ width: el.clientWidth, height: el.clientHeight });
  const currentView = useCallback((el: HTMLCanvasElement): View => view.current ?? fitView(latest.current.all, sizeOf(el)), []);

  const draw = useCallback(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const { width, height } = sizeOf(el);
    const dpr = window.devicePixelRatio || 1;
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawNetwork(ctx, latest.current.scene, currentView(el), { width, height }, readColors(el));
  }, [currentView]);

  const move = useCallback((next: View | null) => {
    view.current = next;
    draw();
  }, [draw]);

  useEffect(() => {
    latest.current = { scene, all: network.nodes };
    draw();
  }, [scene, network, draw]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", draw);
    // React listens to the wheel passively, which would scroll the page as well.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      move(zoomAt(currentView(el), Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.offsetX, e.offsetY));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      resized.disconnect();
      dark.removeEventListener("change", draw);
      el.removeEventListener("wheel", wheel);
    };
  }, [draw, move, currentView]);

  useEffect(() => {
    if (!playing) return;
    const from = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const done = Math.min(1, Math.max(0, (now - from) / PLAY_MS));
      setDay(Math.round(start + (today - start) * done));
      if (done < 1) frame = requestAnimationFrame(step);
      else setPlaying(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, start, today]);

  const zoom = (factor: number) => {
    const el = canvas.current;
    if (el) move(zoomAt(currentView(el), factor, el.clientWidth / 2, el.clientHeight / 2));
  };
  /** Choose a node and bring it to the middle. */
  const goTo = (n: PlacedNode) => {
    const el = canvas.current;
    setSelected(n.id);
    setHovered(null);
    if (!el) return;
    const k = Math.max(1, currentView(el).k);
    move({ k, x: el.clientWidth / 2 - n.x * k, y: el.clientHeight / 2 - n.y * k });
  };

  const point = (e: ReactPointerEvent) => ({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  const under = (e: ReactPointerEvent<HTMLCanvasElement>) => nodeAt(shown.nodes, currentView(e.currentTarget), point(e).x, point(e).y);
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const last = pointers.current.get(e.pointerId);
    if (!last) {
      if (e.pointerType === "mouse") setHovered(under(e)?.id ?? null);
      return;
    }
    const now = point(e);
    if (!moved.current && Math.hypot(now.x - last.x, now.y - last.y) < 4) return;
    moved.current = true;
    const v = currentView(e.currentTarget);
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const factor = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(last.x - other.x, last.y - other.y));
      move(zoomAt(v, factor, other.x, other.y));
    } else {
      move({ ...v, x: v.x + now.x - last.x, y: v.y + now.y - last.y });
    }
    pointers.current.set(e.pointerId, now);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    if (!moved.current) setSelected(under(e)?.id ?? null);
  };

  const play = () => {
    if (!playing) setDay(start);
    setPlaying(!playing);
  };
  const toggleType = (t: NodeType) => {
    const next = new Set(hidden);
    if (!next.delete(t)) next.add(t);
    setHidden(next);
  };

  return (
    <section className="grid gap-3" aria-label="Knowledge graph">
      <div className="grid gap-2">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (matches[0]) goTo(matches[0]);
          }}
        >
          <input type="search" className="input" placeholder="Find someone, a company or a deal…" aria-label="Search the graph" value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
        {words && (
          <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="graph-matches">
            {matches.length === 0 && <span className="text-muted">Nothing here by that name.</span>}
            {matches.slice(0, 6).map((n) => (
              <button key={n.id} type="button" className="flex min-h-8 max-w-full items-center gap-2 rounded-full border border-border bg-card px-3 hover:bg-background" onClick={() => goTo(n)}>
                <span className={`size-2 shrink-0 rounded-full ${DOT[n.type]}`} aria-hidden /> <span className="truncate">{n.label}</span>
              </button>
            ))}
            {matches.length > 6 && <span className="text-muted">and {matches.length - 6} more</span>}
          </div>
        )}
      </div>

      {/* The panel sits over the canvas from sm up, and under it on a phone; the controls always stay on the canvas. */}
      <div className="relative">
        <div className="relative">
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Your network on ${dayLabel(day)}: ${NODE_TYPES.map((t) => `${onDay.nodes.filter((n) => n.type === t).length} ${TYPE_LABELS[t].toLowerCase()}`).join(", ")}. Search above to open one, or use the tables.`}
            className={`block h-[65vh] min-h-96 w-full touch-none rounded-lg border border-border bg-card ${hovered ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"}`}
            data-testid="network-canvas"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              if (pointers.current.size === 0) moved.current = false;
              pointers.current.set(e.pointerId, point(e));
            }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
            onPointerLeave={() => setHovered(null)}
          />

          {start < today && (
            <div className={`${OVERLAY} absolute inset-x-3 top-3 flex items-center gap-3 px-3 py-1 sm:inset-x-auto sm:left-1/2 sm:w-96 sm:-translate-x-1/2`}>
              <button type="button" className="flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-background" aria-label={playing ? "Pause" : "Play how your network grew"} onClick={play}>
                <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden>{playing ? <path d="M4 2h3v12H4zM9 2h3v12H9z" /> : <path d="M4 2l10 6-10 6z" />}</svg>
              </button>
              <input
                type="range"
                className="min-w-0 flex-1 accent-accent"
                min={start}
                max={today}
                value={day}
                aria-label="Show the network as of"
                aria-valuetext={dayLabel(day)}
                onChange={(e) => {
                  setPlaying(false);
                  setDay(Number(e.target.value));
                }}
              />
              <span className="w-24 shrink-0 text-right text-sm tabular-nums" data-testid="graph-day">{dayLabel(day)}</span>
            </div>
          )}

          <div className={`${OVERLAY} absolute bottom-3 left-3 grid p-1 text-sm`} role="group" aria-label="Show or hide">
            {NODE_TYPES.map((t) => (
              <button key={t} type="button" aria-pressed={!hidden.has(t)} className={`flex min-h-8 items-center gap-2 rounded-md px-2 hover:bg-background ${hidden.has(t) ? "opacity-40" : ""}`} onClick={() => toggleType(t)}>
                <span className={`size-2.5 rounded-full ${DOT[t]}`} aria-hidden />
                {TYPE_LABELS[t]}
                <span className="ml-auto pl-3 tabular-nums text-muted">{onDay.nodes.filter((n) => n.type === t).length}</span>
              </button>
            ))}
          </div>

          <div className={`${OVERLAY} absolute bottom-3 right-3 grid`}>
            <button type="button" className="size-9 rounded-md text-lg hover:bg-background" aria-label="Zoom in" onClick={() => zoom(1.4)}>+</button>
            <button type="button" className="size-9 rounded-md text-lg hover:bg-background" aria-label="Zoom out" onClick={() => zoom(1 / 1.4)}>−</button>
            <button type="button" className="flex size-9 items-center justify-center rounded-md hover:bg-background" aria-label="Fit everything" onClick={() => move(null)}>
              <svg viewBox="0 0 16 16" className="size-4 fill-none stroke-current" strokeWidth="1.5" aria-hidden><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /></svg>
            </button>
          </div>
        </div>

        {chosen && <NodePanel node={chosen} network={shown} byId={byId} onChoose={goTo} onClose={() => setSelected(null)} />}
      </div>
    </section>
  );
}

/** What is known about the chosen node, and everything it is linked to on the day shown. */
function NodePanel({ node, network, byId, onChoose, onClose }: { node: PlacedNode; network: PlacedNetwork; byId: Map<string, PlacedNode>; onChoose: (n: PlacedNode) => void; onClose: () => void }) {
  const groups = linksOf(node.id, network);
  return (
    <aside className="mt-3 grid content-start gap-3 rounded-lg border border-border bg-card p-4 text-sm sm:absolute sm:right-3 sm:top-16 sm:mt-0 sm:max-h-[calc(100%-13rem)] sm:w-64 sm:overflow-y-auto sm:shadow-lg" aria-label={node.label} data-testid="node-panel">
      <div className="flex items-start justify-between gap-2">
        <h2 className="flex min-w-0 items-baseline gap-2 font-semibold">
          <span className={`size-2.5 shrink-0 rounded-full ${DOT[node.type]}`} aria-hidden /> <span className="min-w-0 break-words">{node.label}</span>
        </h2>
        <button type="button" className="-mr-2 -mt-2 size-9 shrink-0 rounded-md text-muted hover:bg-background hover:text-foreground" aria-label="Close" onClick={onClose}>×</button>
      </div>
      {node.detail && <p className="text-xs text-muted">{node.detail}</p>}
      {groups.length === 0 && <p className="text-xs text-muted">Not linked to anything yet.</p>}
      {groups.map((g) => (
        <div key={g.label}>
          <h3 className="text-xs text-muted">{g.label}</h3>
          <ul>
            {g.ids.map((id) => {
              const other = byId.get(id)!;
              return (
                <li key={id}>
                  <button type="button" className="flex min-h-8 w-full items-center gap-2 text-left hover:underline" onClick={() => onChoose(other)}>
                    <span className={`size-2 shrink-0 rounded-full ${DOT[other.type]}`} aria-hidden /> <span className="min-w-0 break-words">{other.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <Link href={node.href} className="btn">{node.type === "person" ? "Open person" : "Open company"}</Link>
    </aside>
  );
}
