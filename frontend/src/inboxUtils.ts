/** Pure helpers shared by the Inbox views. */

export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * Split *text* into alternating plain and matched parts.
 *
 * The query is matched case-insensitively and treated as a literal: regex
 * metacharacters in it must not change what matches.
 */
export function splitHighlight(text: string, query: string): HighlightPart[] {
  if (!query || !text) return [{ text, match: false }];

  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const needle = query.toLowerCase();
  return text
    .split(new RegExp(`(${escaped})`, "gi"))
    .map((part) => ({ text: part, match: part.toLowerCase() === needle }));
}

/**
 * Format an inbox timestamp as `YYYY-MM-DD HH:mm:ss` in local time.
 *
 * Unparsable input is returned unchanged rather than rendered as `NaN`.
 */
export function formatInboxDate(dateStr: string | null): string {
  if (!dateStr) return "";

  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;

  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}
