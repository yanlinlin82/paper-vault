import { describe, it, expect } from "vitest";
import {
  computePaperListColumnWidths,
  minimumPaperListWidth,
  readablePaperListWidth,
  shouldAutoHideLibrarySidebar,
  LIBRARY_SIDEBAR_HANDLE_WIDTH,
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
  it("keeps every library column while the width covers the readable total", () => {
    const readable = readablePaperListWidth(LIBRARY_OPTIONS);
    const columns = computePaperListColumnWidths(readable, LIBRARY_OPTIONS);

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
    expect(columns.map((column) => column.width)).toEqual(
      columns.map((column) =>
        column.key in FIXED_COLUMN_WIDTHS
          ? FIXED_COLUMN_WIDTHS[column.key as keyof typeof FIXED_COLUMN_WIDTHS]
          : FLEXIBLE_COLUMN_SPECS[
              column.key as keyof typeof FLEXIBLE_COLUMN_SPECS
            ].preferredWidth,
      ),
    );
    expect(sumWidths(columns)).toBe(readable);
  });

  it("grows the remaining flexible column by the same fraction between the minimum and preferred totals", () => {
    const columns = computePaperListColumnWidths(370, LIBRARY_OPTIONS);
    const widths = widthByKey(columns);

    expect(columns.map((column) => column.key)).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "pdf",
      "notes",
    ]);
    // Visible minimum total 288, preferred total 452; 370 is exactly halfway,
    // so title sits halfway between its 96 minimum and 260 preferred width.
    expect(widths.title).toBe(178);
    expect(sumWidths(columns)).toBe(370);
  });

  it("drops journal first when the width falls just below the readable total", () => {
    const readable = readablePaperListWidth(LIBRARY_OPTIONS);
    const columns = computePaperListColumnWidths(
      readable - 1,
      LIBRARY_OPTIONS,
    );
    const keys = columns.map((column) => column.key);

    expect(keys).not.toContain("journal");
    expect(keys).toContain("title");
    expect(keys).toContain("author");
    expect(keys).toContain("added");
    expect(sumWidths(columns)).toBe(readable - 1);
  });

  it("drops further columns in order as the table narrows", () => {
    const keysAt = (width: number) =>
      computePaperListColumnWidths(width, LIBRARY_OPTIONS).map(
        (column) => column.key,
      );

    // Readable totals: 716 without journal, 606 without added, 496 without
    // author, 452 without year.
    expect(keysAt(716)).not.toContain("journal");
    expect(keysAt(716)).toContain("added");
    expect(keysAt(715)).not.toContain("added");
    expect(keysAt(715)).toContain("author");
    expect(keysAt(606)).toContain("author");
    expect(keysAt(605)).not.toContain("author");
    expect(keysAt(605)).toContain("year");
    expect(keysAt(496)).toContain("year");
    expect(keysAt(495)).not.toContain("year");
    expect(keysAt(600)).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "year",
      "pdf",
      "notes",
    ]);
  });

  it("fits the remaining library columns into 600px with no overflow", () => {
    const columns = computePaperListColumnWidths(600, LIBRARY_OPTIONS);

    expect(sumWidths(columns)).toBe(600);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(Number.isInteger(column.width)).toBe(true);
    }
  });

  it("drops trash columns in the same order but keeps actions", () => {
    const columns = computePaperListColumnWidths(600, TRASH_OPTIONS);
    const keys = columns.map((column) => column.key);

    expect(keys).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "pdf",
      "notes",
      "actions",
    ]);
    expect(keys).toContain("actions");
    expect(sumWidths(columns)).toBe(600);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(Number.isInteger(column.width)).toBe(true);
    }
  });

  it("keeps the trash columns that matter once the table is wide enough", () => {
    const keys = computePaperListColumnWidths(
      readablePaperListWidth(TRASH_OPTIONS),
      TRASH_OPTIONS,
    ).map((column) => column.key);

    expect(keys).toContain("deleted");
    expect(keys).toContain("actions");
  });

  it("keeps the remaining columns at minimum below their minimum total", () => {
    const columns = computePaperListColumnWidths(320, TRASH_OPTIONS);
    const keys = columns.map((column) => column.key);
    const visibleMinimum = keys.reduce(
      (total, key) => total + minimumWidthFor(key),
      0,
    );

    expect(keys).toEqual([
      "num",
      "checkbox",
      "star",
      "title",
      "pdf",
      "notes",
      "actions",
    ]);
    expect(320).toBeLessThan(visibleMinimum);
    expect(sumWidths(columns)).toBe(visibleMinimum);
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

  it("never drops the title or the fixed icon columns", () => {
    const keys = computePaperListColumnWidths(120, LIBRARY_OPTIONS).map(
      (column) => column.key,
    );

    expect(keys).toEqual(["num", "checkbox", "star", "title", "pdf", "notes"]);
  });

  it("keeps every column when the width is unknown (0)", () => {
    const keys = computePaperListColumnWidths(0, LIBRARY_OPTIONS).map(
      (column) => column.key,
    );

    expect(keys).toHaveLength(10);
  });

  it("distributes extra width proportionally while respecting minimums", () => {
    const columns = computePaperListColumnWidths(1400, LIBRARY_OPTIONS);
    const widths = widthByKey(columns);
    const extra = {
      title: widths.title - FLEXIBLE_COLUMN_SPECS.title.preferredWidth,
      author: widths.author - FLEXIBLE_COLUMN_SPECS.author.preferredWidth,
      year: widths.year - FLEXIBLE_COLUMN_SPECS.year.preferredWidth,
    };

    expect(sumWidths(columns)).toBe(1400);
    for (const column of columns) {
      expect(column.width).toBeGreaterThanOrEqual(minimumWidthFor(column.key));
      expect(column.width).toBeGreaterThanOrEqual(
        column.key in FLEXIBLE_COLUMN_SPECS
          ? FLEXIBLE_COLUMN_SPECS[
              column.key as keyof typeof FLEXIBLE_COLUMN_SPECS
            ].preferredWidth
          : 0,
      );
      expect(Number.isInteger(column.width)).toBe(true);
    }
    expect(extra.title).toBeGreaterThan(extra.author);
    expect(extra.title).toBeGreaterThan(extra.year);
    // Surplus above the preferred widths tracks the configured weights
    // (within integer rounding).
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

describe("shouldAutoHideLibrarySidebar", () => {
  it("hides the sidebar once the window cannot fit it beside a readable table", () => {
    const readable = readablePaperListWidth({ showCheckbox: true });
    const threshold = 220 + LIBRARY_SIDEBAR_HANDLE_WIDTH + readable;

    expect(shouldAutoHideLibrarySidebar(threshold, 220)).toBe(false);
    expect(shouldAutoHideLibrarySidebar(threshold - 1, 220)).toBe(true);
  });

  it("accounts for a wider sidebar", () => {
    const readable = readablePaperListWidth({ showCheckbox: true });
    const viewport = 300 + LIBRARY_SIDEBAR_HANDLE_WIDTH + readable - 1;

    expect(shouldAutoHideLibrarySidebar(viewport, 220)).toBe(false);
    expect(shouldAutoHideLibrarySidebar(viewport, 300)).toBe(true);
  });

  it("does not hide the sidebar when the viewport width is unknown", () => {
    expect(shouldAutoHideLibrarySidebar(0, 220)).toBe(false);
    expect(shouldAutoHideLibrarySidebar(Number.NaN, 220)).toBe(false);
  });
});
