import { findPeople } from "./names";
import type { KnownPerson, Question } from "./types";

/** A sentence that asks rather than tells is answered, never saved (spec 0006 section 1). */

const ASKS = /^\s*(?:who|whom|what|what['’]s|who['’]s|when|which|how\s+long|did\s+i|have\s+i)\b/i;
const THIS_WEEK = new RegExp(
  [
    String.raw`who\s+needs\s+me`,
    String.raw`who(?:['’]s|\s+is)\s+due`,
    String.raw`what(?:['’]s|\s+is)\s+due`,
    String.raw`who\s+should\s+i\s+(?:reach\s+out\s+to|talk\s+to|call)`,
    String.raw`who(?:['’]s|\s+is)\s+going\s+cold`,
    String.raw`who\s+am\s+i\s+losing\s+touch\s+with`,
    String.raw`who\s+do\s+i\s+owe`,
    String.raw`what\s+did\s+i\s+promise`,
  ].join("|"),
  "i",
);

export function readQuestion(text: string, people: readonly KnownPerson[]): Question | null {
  if (!ASKS.test(text) && !/\?\s*$/.test(text)) return null;
  const named = findPeople(text, { people });
  const known = new Set(named.flatMap((p) => (p.status === "known" ? [p.personId!] : [])));
  if (known.size === 1 && named.every((p) => p.status === "known")) return { kind: "person", personId: [...known][0] };
  return THIS_WEEK.test(text) ? { kind: "this_week" } : { kind: "unknown" };
}
