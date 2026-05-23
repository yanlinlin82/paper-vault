/** Star color definitions for Gmail-style multi-color stars. */

export interface StarDef {
  key: string;
  label: string;
  color: string;
  hoverColor: string;
}

/** All available star colors in cycling order. */
export const STAR_COLORS: StarDef[] = [
  {
    key: "yellow",
    label: "Yellow star",
    color: "#d4a017",
    hoverColor: "#b3870f",
  },
  {
    key: "orange",
    label: "Orange star",
    color: "#e65100",
    hoverColor: "#bf4300",
  },
  { key: "red", label: "Red star", color: "#c0392b", hoverColor: "#a02d24" },
  {
    key: "purple",
    label: "Purple star",
    color: "#8e24aa",
    hoverColor: "#731d8c",
  },
  { key: "blue", label: "Blue star", color: "#1565c0", hoverColor: "#10509b" },
  {
    key: "green",
    label: "Green star",
    color: "#2e7d32",
    hoverColor: "#246328",
  },
];

const colorMap = new Map(STAR_COLORS.map((s) => [s.key, s]));

export function getStarDef(key: string): StarDef {
  return colorMap.get(key) ?? STAR_COLORS[0];
}

/**
 * Returns the next star color in the cycle, wrapping around.
 */
export function nextStarColor(current: string | null | undefined): string {
  if (!current) return STAR_COLORS[0].key;
  const idx = STAR_COLORS.findIndex((s) => s.key === current);
  if (idx < 0) return STAR_COLORS[0].key;
  const nextIdx = (idx + 1) % STAR_COLORS.length;
  return STAR_COLORS[nextIdx].key;
}

/**
 * Star character (always ★ for filled star, ☆ for empty).
 */
export function starChar(star: string | null | undefined): string {
  return star ? "\u2605" : "\u2606";
}
