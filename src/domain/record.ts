import type { NodeType } from "./network";
import type { Cell } from "./table-view";

/** One person, company or deal as the Intelligence panel shows it (spec 0009 section 3): already worded, ready to draw. */
export interface RecordView {
  /** The node it is in the graph: "deal:<company id>". */
  id: string;
  type: NodeType;
  title: string;
  subtitle: string;
  /** Its own page, and the form it is edited on; no form for an archived record. */
  href: string;
  editHref: string | null;
  fields: { label: string; cell: Cell }[];
  /** Everything the owner has written, by heading. */
  sections: { title: string; items: string[] }[];
  /** What it is linked to in the graph, by how. */
  links: { label: string; to: { id: string; type: NodeType; label: string }[] }[];
  /** Who the owner knows there; null for a person. */
  people: { id: string; name: string; detail: string; spoke: string }[] | null;
  /** Newest first. */
  activity: Activity[];
}

export interface Activity {
  key: string;
  kind: "talk" | "intro" | "stage" | "ask";
  title: string;
  /** What was noted, and what was promised. */
  lines: string[];
  /** "Dec 23, 2026 · Call with Priya Shah". */
  meta: string;
}

/** "deal:<id>" as its two halves, or null when it is not the name of a node. */
export function parseNodeId(id: string): { type: NodeType; id: string } | null {
  const m = /^(person|company|deal):([0-9a-f-]{36})$/.exec(id);
  return m ? { type: m[1] as NodeType, id: m[2] } : null;
}
