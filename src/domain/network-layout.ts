import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";
import type { Network, NetworkLink, NetworkNode } from "./network";

/** A node with its place on the canvas. */
export interface PlacedNode extends NetworkNode {
  x: number;
  y: number;
  /** Radius: a better connected node is larger. */
  r: number;
  /** How many links it has. */
  degree: number;
}

export interface PlacedNetwork {
  nodes: PlacedNode[];
  links: NetworkLink[];
}

interface Body extends SimulationNodeDatum {
  id: string;
  r: number;
}

/** Fewer rounds for a large network, so opening the page stays quick. */
const roundsFor = (n: number) => (n <= 400 ? 300 : n <= 1500 ? 150 : 50);

/**
 * Give every node a place: linked ones near each other, the rest apart. The
 * simulation starts from fixed positions and its own seeded random source, so
 * the same network always gets the same picture.
 */
export function layoutNetwork(net: Network): PlacedNetwork {
  const degree = new Map<string, number>();
  for (const l of net.links) for (const id of [l.from, l.to]) degree.set(id, (degree.get(id) ?? 0) + 1);

  const bodies: Body[] = net.nodes.map((n) => ({ id: n.id, r: Math.min(16, 5 + 2 * Math.sqrt(degree.get(n.id) ?? 0)) }));
  forceSimulation(bodies)
    .force("link", forceLink<Body, { source: string; target: string }>(net.links.map((l) => ({ source: l.from, target: l.to }))).id((b) => b.id).distance(60))
    .force("charge", forceManyBody().strength(-160).distanceMax(500))
    // Wider than tall, as the canvas is.
    .force("x", forceX(0).strength(0.05))
    .force("y", forceY(0).strength(0.09))
    .force("collide", forceCollide<Body>((b) => b.r + 14))
    .stop()
    .tick(roundsFor(bodies.length));

  const round = (v: number | undefined) => Math.round((v ?? 0) * 10) / 10;
  return {
    nodes: net.nodes.map((n, i) => ({ ...n, x: round(bodies[i].x), y: round(bodies[i].y), r: round(bodies[i].r), degree: degree.get(n.id) ?? 0 })),
    links: net.links,
  };
}
