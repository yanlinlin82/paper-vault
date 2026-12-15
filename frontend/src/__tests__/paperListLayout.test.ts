import { describe, it, expect } from "vitest";
import {
  computePaperListColumnWidths,
  minimumPaperListWidth,
  FIXED_COLUMN_WIDTHS,
  FLEXIBLE_COLUMN_SPECS,
  type PaperListColumnKey,
  type PaperListColumnOptions,
  type PaperListColumnWidth,
} from "../paperListLayout";

const LIBRARY_OPTIONS: PaperListColumnOptions = {
  showCheckbox: true,
};

const TRASH_OPTIONS: PaperListColumnOptions = {
  showCheckbox: true,
  showDeleted: true,
  showActions: true,
};

function minimumWidthFor(key: PaperListColumnKey): number {
  if (key in FIXED_COLUMN_WIDTHS) {
    return FIXED_COLUMN_WIDTHS[key as keyof typeof FIXED_COLUMN_WIDTHS];
  }
  return FLEXIBLE_COLUMN_SPECS[key as keyof typeof FLEXIBLE_COLUMN_SPECS]
    .minWidth;
}

function sumWidths(columns: PaperListColumnWidth[]): number {
  return columns.reduce((sum, column) => sum + column.width, 0);
}

function widthByKey(
  columns: PaperListColumnWidth[],
): Record<PaperListColumnKey, number> {
  return Object.fromEntries(
    columns.map((column) => [column.key, column.width]),
  ) as Record<PaperListColumnKey, number>;
}

describe("computePaperListColumnWidths", () => {
  it("fits library columns exactly into 600px with no overflow", () => {
    const columns = computePaperListColumnWidths(600, LIBRARY_OPTIONS);

    expect(columns.map((column) => column.key)).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "author",
      "year",
      "journal",
      "added",
      "pdf",
      "notes",
    ]);
    expect(sumWidths(columns)).toBe(600);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(Number.isInteger(column.width)).toBe(true);
    }
  });

  it("fits trash columns within 600px and keeps every column", () => {
    const columns = computePaperListColumnWidths(600, TRASH_OPTIONS);
    const keys = columns.map((column) => column.key);

    expect(keys).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "author",
      "year",
      "journal",
      "added",
      "deleted",
      "pdf",
      "notes",
      "actions",
    ]);
    expect(keys).toContain("deleted");
    expect(keys).toContain("actions");
    expect(sumWidths(columns)).toBe(600);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(Number.isInteger(column.width)).toBe(true);
    }
  });

  it("keeps all columns at minimum below the minimum total width", () => {
    const minimumTotal = minimumPaperListWidth(TRASH_OPTIONS);
    const columns = computePaperListColumnWidths(320, TRASH_OPTIONS);

    expect(320).toBeLessThan(minimumTotal);
    expect(columns.map((column) => column.key)).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "author",
      "year",
      "journal",
      "added",
      "deleted",
      "pdf",
      "notes",
      "actions",
    ]);
    expect(sumWidths(columns)).toBe(minimumTotal);
    for (const column of columns) {
      expect(column.width).toBe(minimumWidthFor(column.key));
      expect(column.width).toBeGreaterThan(0);
    }
    // Fixed icon/number columns stay wide enough not to clip.
    expect(FIXED_COLUMN_WIDTHS.num).toBeGreaterThanOrEqual(40);
    expect(FIXED_COLUMN_WIDTHS.checkbox).toBeGreaterThanOrEqual(30);
    expect(FIXED_COLUMN_WIDTHS.star).toBeGreaterThanOrEqual(32);
    expect(FIXED_COLUMN_WIDTHS.pdf).toBeGreaterThanOrEqual(36);
    expect(FIXED_COLUMN_WIDTHS.notes).toBeGreaterThanOrEqual(44);
    expect(minimumPaperListWidth(TRASH_OPTIONS)).toBeLessThanOrEqual(600);
    expect(minimumPaperListWidth(LIBRARY_OPTIONS)).toBeLessThanOrEqual(600);
  });

  it("distributes extra width proportionally while respecting minimums", () => {
    const columns = computePaperListColumnWidths(1400, LIBRARY_OPTIONS);
    const widths = widthByKey(columns);
    const extra = {
      title:
        widths.title -
        FLEXIBLE_COLUMN_SPECS.title.minWidth,
      author:
        widths.author -
        FLEXIBLE_COLUMN_SPECS.author.minWidth,
      year:
        widths.year -
        FLEXIBLE_COLUMN_SPECS.year.minWidth,
    };

    expect(sumWidths(columns)).toBe(1400);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(Number.isInteger(column.width)).toBe(true);
    }
    expect(extra.title).toBeGreaterThan(extra.author);
    expect(extra.title).toBeGreaterThan(extra.year);
    // Growth tracks the configured weights (within integer rounding).
    const titlePerWeight =
      extra.title / FLEXIBLE_COLUMN_SPECS.title.weight;
    const authorPerWeight =
      extra.author / FLEXIBLE_COLUMN_SPECS.author.weight;
    const yearPerWeight = extra.year / FLEXIBLE_COLUMN_SPECS.year.weight;
    expect(Math.abs(titlePerWeight - authorPerWeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(titlePerWeight - yearPerWeight)).toBeLessThanOrEqual(1);
  });

  it("omits the checkbox column when selection is unavailable", () => {
    const columns = computePaperListColumnWidths(600, {});
    const keys = columns.map((column) => column.key);

    expect(keys).not.toContain("checkbox");
    expect(keys).toContain("num");
    expect(keys).toContain("star");
    expect(sumWidths(columns)).toBe(600);
  });

  it("omits trash-only columns when trash actions are absent", () => {
    const columns = computePaperListColumnWidths(600, {
      showCheckbox: false,
      showDeleted: true,
      showActions: false,
    });
    const keys = columns.map((column) => column.key);

    expect(keys).toContain("deleted");
    expect(keys).not.toContain("actions");
    expect(keys).not.toContain("checkbox");
    expect(sumWidths(columns)).toBe(600);

    const library = computePaperListColumnWidths(600, {
      showDeleted: false,
      showActions: false,
    });
    expect(library.map((column) => column.key)).not.toContain("deleted");
    expect(library.map((column) => column.key)).not.toContain("actions");
  });
});
