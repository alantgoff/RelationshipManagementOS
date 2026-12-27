import type { NetworkLink, NodeType } from "@/domain/network";
import type { PlacedNode } from "@/domain/network-layout";

/**
 * Drawing the network on a canvas (spec 0009 section 1), and finding what is
 * under a pointer. The view maps the layout to the canvas: screen = place * k + offset.
 */

export interface View {
  k: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface GraphColors {
  node: Record<NodeType, string>;
  link: string;
  text: string;
  surface: string;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const LABEL_FONT = "12px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const LABEL_HEIGHT = 15;
/** Kept clear around a fitted network: the time slider sits at the top. */
const INSET = { top: 84, bottom: 40, side: 60 };

const place = (n: { x: number; y: number }, v: View) => ({ x: n.x * v.k + v.x, y: n.y * v.k + v.y });
/** Nodes grow slower than the distances between them, so zooming in spreads a cluster out. */
const radius = (n: PlacedNode, v: View) => n.r * Math.min(1.6, Math.max(0.45, Math.sqrt(v.k)));

/** The view that shows all of `nodes`. */
export function fitView(nodes: PlacedNode[], { width, height }: Size): View {
  if (nodes.length === 0) return { k: 1, x: width / 2, y: height / 2 };
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const n of nodes) {
    left = Math.min(left, n.x);
    right = Math.max(right, n.x);
    top = Math.min(top, n.y);
    bottom = Math.max(bottom, n.y);
  }
  const room = { width: Math.max(50, width - 2 * INSET.side), height: Math.max(50, height - INSET.top - INSET.bottom) };
  const k = Math.max(MIN_ZOOM, Math.min(1.8, room.width / Math.max(1, right - left), room.height / Math.max(1, bottom - top)));
  return { k, x: width / 2 - ((left + right) / 2) * k, y: INSET.top + room.height / 2 - ((top + bottom) / 2) * k };
}

/** Zoom by `factor`, keeping the point at (px, py) where it is. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * factor));
  return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
}

/** The nearest node within reach of a pointer, a little beyond its edge. */
export function nodeAt(nodes: PlacedNode[], v: View, px: number, py: number): PlacedNode | null {
  let best: PlacedNode | null = null;
  let nearest = Infinity;
  for (const n of nodes) {
    const p = place(n, v);
    const d = Math.hypot(p.x - px, p.y - py) - radius(n, v);
    if (d < 8 && d < nearest) [best, nearest] = [n, d];
  }
  return best;
}

export interface Scene {
  nodes: PlacedNode[];
  links: NetworkLink[];
  /** The nodes to keep bright, dimming the rest; null when nothing is singled out. */
  bright: ReadonlySet<string> | null;
  /** The node chosen or pointed at: ringed, with its links drawn strong. */
  focus: string | null;
}

export function drawNetwork(ctx: CanvasRenderingContext2D, scene: Scene, v: View, size: Size, colors: GraphColors): void {
  const { nodes, links, bright, focus } = scene;
  ctx.clearRect(0, 0, size.width, size.height);
  const at = new Map(nodes.map((n) => [n.id, { node: n, ...place(n, v), r: radius(n, v) }]));

  for (const strong of [false, true]) {
    ctx.beginPath();
    for (const l of links) {
      const [a, b] = [at.get(l.from), at.get(l.to)];
      if (!a || !b || (l.from === focus || l.to === focus) !== strong) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.globalAlpha = strong ? 1 : bright ? 0.2 : 0.6;
    ctx.strokeStyle = strong ? colors.text : colors.link;
    ctx.lineWidth = strong ? 1.5 : 1;
    ctx.stroke();
  }

  const seen = [...at.values()].filter((p) => p.x > -40 && p.y > -40 && p.x < size.width + 40 && p.y < size.height + 40);
  for (const p of seen) {
    ctx.globalAlpha = bright && !bright.has(p.node.id) ? 0.2 : 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fillStyle = colors.node[p.node.type];
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.node.id === focus ? colors.text : colors.surface;
    ctx.stroke();
  }

  // Labels: the singled-out first, then the best connected, below the node or else above; one that would cover a label or a node is left out.
  ctx.font = LABEL_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.text;
  const rank = (p: { node: PlacedNode }) => (p.node.id === focus ? 1e6 : bright?.has(p.node.id) ? 1e3 : 0) + p.node.degree;
  /** A dimmed node may sit under a label; a bright one may not. */
  const solid = bright ? seen.filter((p) => bright.has(p.node.id)) : seen;
  const placed: { left: number; right: number; top: number }[] = [];
  for (const p of [...seen].sort((a, b) => rank(b) - rank(a))) {
    if (bright && !bright.has(p.node.id)) continue;
    const label = p.node.label.length > 28 ? `${p.node.label.slice(0, 27)}…` : p.node.label;
    const half = ctx.measureText(label).width / 2 + 3;
    const left = p.x - half;
    const right = p.x + half;
    const free = (top: number) =>
      !placed.some((o) => left < o.right && right > o.left && Math.abs(top - o.top) < LABEL_HEIGHT) &&
      !solid.some((o) => o !== p && o.x + o.r > left && o.x - o.r < right && o.y + o.r > top && o.y - o.r < top + LABEL_HEIGHT);
    const below = p.y + p.r + 3;
    const top = [below, p.y - p.r - 3 - LABEL_HEIGHT].find(free) ?? (p.node.id === focus ? below : null);
    if (top == null) continue;
    placed.push({ left, right, top });
    ctx.globalAlpha = bright || p.node.degree > 0 ? 0.9 : 0.6;
    ctx.fillText(label, p.x, top);
  }
  ctx.globalAlpha = 1;
}
