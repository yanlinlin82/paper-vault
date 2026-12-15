/**
 * Pure column-width allocator for the PaperList table.
 *
 * Rendered column order (matches PaperList.tsx):
 *   num, checkbox (optional), star,
 *   title, author, year, journal, added,
 *   deleted (trash only), pdf, notes, actions (trash only).
 *
 * Fixed columns keep a constant width so icons and row numbers are never
 * clipped. Flexible columns have three numbers: a minimum width, a preferred
 * (readable) width and a weight. When the available width cannot give every
 * column its preferred width, content columns are dropped in a fixed priority
 * order (journal, added, author, year, deleted) so the columns that remain
 * still read clearly. Any width left over once every visible column is at its
 * minimum is shared out proportionally to the weights. Widths are integers and
 * sum to the available width when it is at least the minimum total of the
 * visible columns; below that every visible column keeps its minimum (the
 * wrapper scrolls at very small widths).
 */

export type PaperListFixedColumnKey =
  | "num"
  | "checkbox"
  | "star"
  | "pdf"
  | "notes"
  | "actions";

export type PaperListFlexibleColumnKey =
  | "title"
  | "author"
  | "year"
  | "journal"
  | "added"
  | "deleted";

export type PaperListColumnKey =
  | PaperListFixedColumnKey
  | PaperListFlexibleColumnKey;

export interface PaperListColumnWidth {
  key: PaperListColumnKey;
  width: number;
}

export interface PaperListColumnOptions {
  /** Render the selection checkbox column (PaperList's onCheckChange). */
  showCheckbox?: boolean;
  /** Render the trash "Deleted" timestamp column. */
  showDeleted?: boolean;
  /** Render the trash Actions column (restore / delete forever). */
  showActions?: boolean;
}

export interface PaperListFlexibleColumnSpec {
  minWidth: number;
  /** Width at which typical content reads without clipping or hard wrapping. */
  preferredWidth: number;
  weight: number;
}

/** Fixed widths (px) for columns whose content must not be clipped. */
export const FIXED_COLUMN_WIDTHS: Record<PaperListFixedColumnKey, number> = {
  num: 42,
  checkbox: 32,
  star: 36,
  pdf: 36,
  notes: 46,
  actions: 60,
};

/**
 * Minimum widths and proportional weights for content columns. Adjust these
 * together so the library and trash minimum totals stay below the narrow
 * ~600px table target.
 */
export const FLEXIBLE_COLUMN_SPECS: Record<
  PaperListFlexibleColumnKey,
  PaperListFlexibleColumnSpec
> = {
  title: { minWidth: 96, preferredWidth: 260, weight: 5 },
  author: { minWidth: 48, preferredWidth: 110, weight: 2 },
  year: { minWidth: 36, preferredWidth: 44, weight: 1 },
  journal: { minWidth: 40, preferredWidth: 140, weight: 2 },
  added: { minWidth: 56, preferredWidth: 110, weight: 1 },
  deleted: { minWidth: 56, preferredWidth: 110, weight: 1 },
};

/**
 * Order in which content columns are dropped once the available width falls
 * below the total of the preferred widths. Title and the fixed icon columns
 * are never dropped.
 */
export const COLUMN_HIDE_ORDER: PaperListFlexibleColumnKey[] = [
  "journal",
  "added",
  "author",
  "year",
  "deleted",
];

/** Width of the resize handle between the library sidebar and the content. */
export const LIBRARY_SIDEBAR_HANDLE_WIDTH = 6;

function columnMinimumWidth(key: PaperListColumnKey): number {
  return isFlexibleColumn(key)
    ? FLEXIBLE_COLUMN_SPECS[key].minWidth
    : FIXED_COLUMN_WIDTHS[key];
}

function columnPreferredWidth(key: PaperListColumnKey): number {
  return isFlexibleColumn(key)
    ? FLEXIBLE_COLUMN_SPECS[key].preferredWidth
    : FIXED_COLUMN_WIDTHS[key];
}

function isFlexibleColumn(
  key: PaperListColumnKey,
): key is PaperListFlexibleColumnKey {
  return key in FLEXIBLE_COLUMN_SPECS;
}

function visibleColumnKeys(
  options: PaperListColumnOptions,
): PaperListColumnKey[] {
  const keys: PaperListColumnKey[] = ["num"];
  if (options.showCheckbox) keys.push("checkbox");
  keys.push("star");
  keys.push("title", "author", "year", "journal", "added");
  if (options.showDeleted) keys.push("deleted");
  keys.push("pdf", "notes");
  if (options.showActions) keys.push("actions");
  return keys;
}

/** Sum of the minimum widths of every currently visible column. */
export function minimumPaperListWidth(
  options: PaperListColumnOptions = {},
): number {
  return visibleColumnKeys(options).reduce(
    (total, key) => total + columnMinimumWidth(key),
    0,
  );
}

/** Sum of the widths at which every column reads clearly. */
export function readablePaperListWidth(
  options: PaperListColumnOptions = {},
): number {
  return visibleColumnKeys(options).reduce(
    (total, key) => total + columnPreferredWidth(key),
    0,
  );
}

/**
 * Whether the window is too narrow to keep the library sidebar docked beside a
 * table whose columns all read clearly; the sidebar becomes a drawer instead.
 */
export function shouldAutoHideLibrarySidebar(
  viewportWidth: number,
  sidebarWidth: number,
): boolean {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return false;
  const readableTable = readablePaperListWidth({ showCheckbox: true });
  return viewportWidth < sidebarWidth + LIBRARY_SIDEBAR_HANDLE_WIDTH + readableTable;
}

/**
 * Drop content columns in priority order until the remaining columns fit their
 * preferred widths, or nothing is left to drop.
 */
function selectVisibleColumns(
  keys: PaperListColumnKey[],
  target: number,
): PaperListColumnKey[] {
  if (target <= 0) return keys;
  const visible = [...keys];
  const preferredTotal = (cols: PaperListColumnKey[]) =>
    cols.reduce((total, key) => total + columnPreferredWidth(key), 0);
  for (const key of COLUMN_HIDE_ORDER) {
    if (preferredTotal(visible) <= target) break;
    const index = visible.indexOf(key);
    if (index !== -1) visible.splice(index, 1);
  }
  return visible;
}

/**
 * Compute ordered integer widths for the visible PaperList columns.
 */
export function computePaperListColumnWidths(
  availableWidth: number,
  options: PaperListColumnOptions = {},
): PaperListColumnWidth[] {
  const target = Number.isFinite(availableWidth)
    ? Math.max(0, Math.floor(availableWidth))
    : 0;
  const keys = selectVisibleColumns(visibleColumnKeys(options), target);
  const minimumTotal = keys.reduce(
    (total, key) => total + columnMinimumWidth(key),
    0,
  );

  // Below the floor (or exactly at it) every visible column keeps its minimum.
  if (target <= minimumTotal) {
    return keys.map((key) => ({ key, width: columnMinimumWidth(key) }));
  }

  const preferredTotal = keys.reduce(
    (total, key) => total + columnPreferredWidth(key),
    0,
  );
  const flexibleKeys = keys.filter(isFlexibleColumn);
  const totalWeight = flexibleKeys.reduce(
    (sum, key) => sum + FLEXIBLE_COLUMN_SPECS[key].weight,
    0,
  );
  // Between the minimum and the preferred totals every flexible column grows
  // from its minimum towards its preferred width by the same fraction; above
  // the preferred total the surplus is shared out by weight.
  const headroom = preferredTotal - minimumTotal;
  const growFraction = headroom > 0 ? (target - minimumTotal) / headroom : 1;
  const surplus = target - preferredTotal;

  // Allocate fractional widths, then hand out the remaining pixels by largest
  // remainder so integer widths sum exactly to the target.
  const allocated = new Map<PaperListColumnKey, number>();
  const remainders: { key: PaperListFlexibleColumnKey; remainder: number }[] =
    [];
  let used = 0;

  for (const key of keys) {
    if (!isFlexibleColumn(key)) {
      const width = FIXED_COLUMN_WIDTHS[key];
      allocated.set(key, width);
      used += width;
      continue;
    }
    const spec = FLEXIBLE_COLUMN_SPECS[key];
    const exact =
      surplus > 0
        ? spec.preferredWidth +
          (totalWeight > 0 ? (surplus * spec.weight) / totalWeight : 0)
        : spec.minWidth +
          Math.min(1, growFraction) * (spec.preferredWidth - spec.minWidth);
    const whole = Math.floor(exact);
    allocated.set(key, whole);
    used += whole;
    remainders.push({ key, remainder: exact - whole });
  }

  let remaining = target - used;
  remainders.sort((a, b) => b.remainder - a.remainder);
  for (let index = 0; index < remainders.length && remaining > 0; index += 1) {
    const { key } = remainders[index];
    allocated.set(key, (allocated.get(key) ?? 0) + 1);
    remaining -= 1;
  }

  return keys.map((key) => ({
    key,
    width: allocated.get(key) ?? 0,
  }));
}
