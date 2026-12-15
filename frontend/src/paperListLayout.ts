/**
 * Pure column-width allocator for the PaperList table.
 *
 * Rendered column order (matches PaperList.tsx):
 *   num, checkbox (optional), star,
 *   title, author, year, journal, added,
 *   deleted (trash only), pdf, notes, actions (trash only).
 *
 * Fixed columns keep a constant width so icons and row numbers are never
 * clipped. Flexible columns have a minimum width and a weight; any width left
 * over once every column is at its minimum is shared out proportionally to
 * those weights. Widths are integers and always sum to the available width
 * when it is at least the minimum total. Below the minimum total every column
 * stays at its minimum (the wrapper may scroll at very small widths rather
 * than hiding columns).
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
  title: { minWidth: 96, weight: 5 },
  author: { minWidth: 48, weight: 2 },
  year: { minWidth: 36, weight: 1 },
  journal: { minWidth: 40, weight: 2 },
  added: { minWidth: 56, weight: 1 },
  deleted: { minWidth: 56, weight: 1 },
};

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
  return visibleColumnKeys(options).reduce((total, key) => {
    return (
      total +
      (isFlexibleColumn(key)
        ? FLEXIBLE_COLUMN_SPECS[key].minWidth
        : FIXED_COLUMN_WIDTHS[key])
    );
  }, 0);
}

/**
 * Compute ordered integer widths for the visible PaperList columns.
 */
export function computePaperListColumnWidths(
  availableWidth: number,
  options: PaperListColumnOptions = {},
): PaperListColumnWidth[] {
  const keys = visibleColumnKeys(options);
  const minimumTotal = keys.reduce((total, key) => {
    return (
      total +
      (isFlexibleColumn(key)
        ? FLEXIBLE_COLUMN_SPECS[key].minWidth
        : FIXED_COLUMN_WIDTHS[key])
    );
  }, 0);

  const target = Number.isFinite(availableWidth)
    ? Math.max(0, Math.floor(availableWidth))
    : 0;

  // Below the floor (or exactly at it) every column keeps its minimum.
  if (target <= minimumTotal) {
    return keys.map((key) => ({
      key,
      width: isFlexibleColumn(key)
        ? FLEXIBLE_COLUMN_SPECS[key].minWidth
        : FIXED_COLUMN_WIDTHS[key],
    }));
  }

  const extra = target - minimumTotal;
  const flexibleKeys = keys.filter(isFlexibleColumn);
  const totalWeight = flexibleKeys.reduce(
    (sum, key) => sum + FLEXIBLE_COLUMN_SPECS[key].weight,
    0,
  );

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
      spec.minWidth + (totalWeight > 0 ? (extra * spec.weight) / totalWeight : 0);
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
