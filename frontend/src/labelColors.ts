export const LABEL_COLOR_NAMES = [
  "blue",
  "red",
  "green",
  "orange",
  "purple",
  "teal",
  "pink",
  "amber",
  "indigo",
  "cyan",
] as const;

export type LabelColorName = (typeof LABEL_COLOR_NAMES)[number];

const LABEL_COLORS = LABEL_COLOR_NAMES.length;

function hashString(s: string): number {
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * Return a CSS class for the label dot colour.
 *
 * Priority:
 * 1. If a persisted `color` is provided, use that.
 * 2. Otherwise, hash the label name to pick a deterministic colour.
 */
export function labelColorClass(
  name: string,
  persistedColor?: string | null,
): string {
  if (persistedColor && LABEL_COLOR_NAMES.includes(persistedColor as any)) {
    return `label-color-${persistedColor}`;
  }
  const idx = hashString(name) % LABEL_COLORS;
  return `label-color-${LABEL_COLOR_NAMES[idx]}`;
}

/** Return the numeric index of a colour name (0-based), or -1. */
export function colorIndex(name: string): number {
  const idx = LABEL_COLOR_NAMES.indexOf(name as LabelColorName);
  return idx;
}
