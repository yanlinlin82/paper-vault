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
 * Return a CSS class for a project's color badge.
 * Defaults to "orange" if no color is specified.
 */
export function projectColorClass(color?: string | null): string {
  if (color && LABEL_COLOR_NAMES.includes(color as any)) {
    return `label-color-${color}`;
  }
  return "label-color-orange";
}
