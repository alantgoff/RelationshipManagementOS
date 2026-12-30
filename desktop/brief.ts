const MAX_LINES = 3;
const MAX_LENGTH = 220;

/** The first lines of a brief the tick has just written, for the notification; null when it wrote none. */
export function briefToShow(answer: unknown): string | null {
  const results = (answer as { results?: { sent?: boolean; text?: unknown }[] } | null)?.results;
  const text = Array.isArray(results) ? results.find((r) => r?.sent && typeof r.text === "string" && r.text.trim())?.text : null;
  if (typeof text !== "string") return null;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, MAX_LINES).join("\n");
  return lines.length > MAX_LENGTH ? `${lines.slice(0, MAX_LENGTH - 1).trimEnd()}…` : lines;
}

/** Shows a notification through macOS's own script runner. The words travel as arguments, so nothing in them is ever run. */
export const osascriptArgs = (title: string, body: string): string[] =>
  ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"].flatMap((line) => ["-e", line]).concat(title, body);
