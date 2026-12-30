/**
 * Text helpers shared by replies, the brief and the thread summary.
 */

/**
 * Remove model reasoning. Keeps only what follows the last `</think>`, then
 * drops an unterminated `<think>` tail (a reply cut off mid-reasoning), so
 * neither a lone closing tag nor a truncated block reaches the owner.
 */
export function stripReasoning(text: string): string {
  let t = text;
  const close = t.toLowerCase().lastIndexOf("</think>");
  if (close >= 0) t = t.slice(close + "</think>".length);
  const open = t.search(/<think>/i);
  if (open >= 0) t = t.slice(0, open);
  return t.trim();
}

/**
 * Strip reasoning, tool-call markup a model wrote as text (some servers keep
 * tools in the prompt when tool_choice is "none"), and markdown that doesn't
 * render in iMessage.
 */
export function cleanReply(text: string): string {
  return stripReasoning(text)
    .replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/gi, "")
    .replace(/<\/?tool_call>/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Split long text into at most `maxParts` messages at paragraph or sentence boundaries. */
export function splitMessage(text: string, maxChars = 1200, maxParts = 3): string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > maxChars && parts.length < maxParts - 1) {
    const window = rest.slice(0, maxChars);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(". ") + 1);
    const at = cut > maxChars / 3 ? cut : maxChars;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  parts.push(rest.length > maxChars ? `${rest.slice(0, maxChars - 1)}…` : rest);
  return parts.filter(Boolean);
}

/** The first `max` UTF-16 units of `text`, one fewer where the cut would split a surrogate pair (half an emoji). */
export function sliceWhole(text: string, max: number): string {
  const end = max > 0 && max < text.length && /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
  return text.slice(0, end);
}

/** The first line of a drafted message that says something, past an email's subject, cut to `max`. */
export function openingLine(body: string, max: number): string {
  const line = body.split("\n").find((l) => l.trim() && !/^subject:/i.test(l)) ?? body;
  return line.trim().slice(0, max);
}

/** Whether text cut from a message leaves an <attachment> block open. */
export function leavesAttachmentOpen(text: string): boolean {
  return (text.match(/<attachment\b/g) ?? []).length > (text.match(/<\/attachment>/g) ?? []).length;
}

/** Escape text placed inside an XML-ish delimiter so it can't close or forge tags. */
export function escapeTagText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
