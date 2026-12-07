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

/**
 * Return a CSS class for the label dot colour.
 *
 * Priority:
 * 1. If a persisted `color` is provided, use that.
 * 2. Otherwise, default to blue.
 */
export function labelColorClass(
  name: string,
  persistedColor?: string | null,
): string {
  if (persistedColor && LABEL_COLOR_NAMES.includes(persistedColor as any)) {
    return `label-color-${persistedColor}`;
  }
  return "label-color-blue";
}

/** Return the numeric index of a colour name (0-based), or -1. */
export function colorIndex(name: string): number {
  const idx = LABEL_COLOR_NAMES.indexOf(name as LabelColorName);
  return idx;
}

/**
 * Return the row-accent class for a label's text colour.
 *
 * A label whose definition carries a text colour paints the paper-list row
 * text of the papers that carry it (see ``.row-accent-*`` in App.css).  The
 * generic ``row-accent`` class is the hook the CSS rule matches; the
 * ``row-accent-<colour>`` class supplies the ``--row-accent`` value.
 * Unknown or missing colours return "" so the row keeps its default styling.
 */
export function labelRowAccentClass(textColor?: string | null): string {
  if (textColor && LABEL_COLOR_NAMES.includes(textColor as LabelColorName)) {
    return `row-accent row-accent-${textColor}`;
  }
  return "";
}

/**
 * Resolve the row-accent class for a paper from its labels.
 *
 * The first label carrying a text colour wins, so the order in which the
 * paper lists its labels decides precedence.
 */
export function paperRowAccentClass(
  labels: string[] | null | undefined,
  textColors: Record<string, string> | null | undefined,
): string {
  if (!labels || !textColors) return "";
  for (const label of labels) {
    const cls = labelRowAccentClass(textColors[label]);
    if (cls) return cls;
  }
  return "";
}
