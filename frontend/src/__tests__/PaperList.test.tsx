import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import PaperList from "../components/PaperList";
import type { Paper } from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePaper(key: string): Paper {
  return {
    key,
    entry_type: "article",
    raw_bib: "",
    files: [],
    labels: [],
  };
}

const baseProps = {
  papers: [makePaper("p1"), makePaper("p2")],
  selectedKey: null as string | null,
  onSelect: vi.fn(),
  onOpenPaper: vi.fn(),
  loading: false,
};

function getWrapper(): HTMLElement {
  const el = document.querySelector(".library-table-wrapper");
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Scroll position preservation
// ---------------------------------------------------------------------------

describe("PaperList scroll preservation", () => {
  it("restores the scroll position after the list remounts", () => {
    const first = render(<PaperList {...baseProps} />);
    const wrapper = getWrapper();
    wrapper.scrollTop = 150;
    wrapper.scrollLeft = 30;
    first.unmount();

    render(<PaperList {...baseProps} />);
    const remounted = getWrapper();
    expect(remounted.scrollTop).toBe(150);
    expect(remounted.scrollLeft).toBe(30);
  });

  it("keeps library and trash scroll positions separate", () => {
    // Library list scrolled down
    const library = render(<PaperList {...baseProps} />);
    getWrapper().scrollTop = 100;
    library.unmount();

    // Trash list scrolled elsewhere
    const trash = render(<PaperList {...baseProps} showTrashActions />);
    getWrapper().scrollTop = 40;
    trash.unmount();

    // Remounting the library list restores the library position
    const libraryAgain = render(<PaperList {...baseProps} />);
    expect(getWrapper().scrollTop).toBe(100);
    libraryAgain.unmount();

    // Remounting the trash list restores the trash position
    const trashAgain = render(<PaperList {...baseProps} showTrashActions />);
    expect(getWrapper().scrollTop).toBe(40);
    trashAgain.unmount();
  });

  it("restores position after a loading refresh (table swap)", () => {
    const first = render(<PaperList {...baseProps} />);
    const wrapper = getWrapper();
    wrapper.scrollTop = 88;
    first.rerender(<PaperList {...baseProps} loading />);

    // Loading branch has no table; then the table comes back with position
    first.rerender(<PaperList {...baseProps} />);
    expect(getWrapper().scrollTop).toBe(88);
  });
});

// ---------------------------------------------------------------------------
// Double-click and tab-open indicator
// ---------------------------------------------------------------------------

/** Mirrors App.tsx state so the double-click deselect interaction reproduces. */
function Harness({
  openTabKeys,
  onOpenPaper = vi.fn(),
}: {
  openTabKeys?: Set<string>;
  onOpenPaper?: (paper: Paper, tab?: string) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
  return (
    <PaperList
      {...baseProps}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      onOpenPaper={onOpenPaper}
      checkedKeys={checkedKeys}
      onCheckChange={setCheckedKeys}
      openTabKeys={openTabKeys}
    />
  );
}

describe("PaperList double-click", () => {
  it("keeps the double-clicked row selected and opens its tab", async () => {
    const user = userEvent.setup();
    const onOpenPaper = vi.fn();
    render(<Harness onOpenPaper={onOpenPaper} />);

    await user.dblClick(screen.getByText("p1"));

    // The tab must open for the double-clicked paper…
    expect(onOpenPaper).toHaveBeenCalledTimes(1);
    expect(onOpenPaper).toHaveBeenCalledWith(makePaper("p1"));
    // …and the row must stay in the same selected/checked state a single
    // click would leave it in, so returning to the list shows where the tab
    // came from (the second click must not deselect it).
    const row = screen.getByText("p1").closest("tr");
    expect(row).not.toBeNull();
    expect(row!.className).toContain("selected");
    const checkbox = within(row as HTMLElement).getByRole("checkbox");
    expect(checkbox).toBeChecked();
  });
});

describe("PaperList tab-open indicator", () => {
  it("shows the indicator only on rows whose paper has an open tab", () => {
    render(<Harness openTabKeys={new Set(["p1"])} />);

    const rowP1 = screen.getByText("p1").closest("tr") as HTMLElement;
    const rowP2 = screen.getByText("p2").closest("tr") as HTMLElement;
    expect(within(rowP1).getByLabelText("Tab open")).toBeInTheDocument();
    expect(within(rowP2).queryByLabelText("Tab open")).toBeNull();
  });
});

describe("PaperList row text accent", () => {
  function accentedPapers(): Paper[] {
    return [
      { ...makePaper("paid"), title: "Paid paper", labels: ["paid"] },
      { ...makePaper("plain"), title: "Plain paper", labels: ["topic/x"] },
    ];
  }

  it("adds the row-accent class only to papers whose label has a text colour", () => {
    render(
      <PaperList
        {...baseProps}
        papers={accentedPapers()}
        labelTextColors={{ paid: "red" }}
      />,
    );

    const paidRow = screen.getByText("Paid paper").closest("tr") as HTMLElement;
    const plainRow = screen.getByText("Plain paper").closest("tr") as HTMLElement;
    // The generic class is what the CSS rule matches; the colour class
    // supplies the --row-accent value.
    expect(paidRow.className).toContain("row-accent");
    expect(paidRow.className).toContain("row-accent-red");
    expect(plainRow.className).not.toContain("row-accent");
  });

  it("leaves every row plain when no label text colours are configured", () => {
    render(<PaperList {...baseProps} papers={accentedPapers()} />);

    const paidRow = screen.getByText("Paid paper").closest("tr") as HTMLElement;
    expect(paidRow.className).not.toContain("row-accent");
  });
});

describe("PaperList Venue column", () => {
  it("renders_Venue_header_and_derived_cell", () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    const observers: {
      callback: ResizeObserverCallback;
      elements: Element[];
    }[] = [];

    class MockResizeObserver {
      callback: ResizeObserverCallback;
      elements: Element[] = [];

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        observers.push(this);
      }

      observe(element: Element) {
        this.elements.push(element);
      }

      unobserve() {}

      disconnect() {}

      trigger() {
        this.callback([], this as unknown as ResizeObserver);
      }
    }

    // test-setup defines ResizeObserver as writable but non-configurable.
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const papers: Paper[] = [
        {
          ...makePaper("preprint"),
          title: "Preprint paper",
          eprint: "2401.12345",
          archiveprefix: "arxiv",
        },
      ];
      render(<PaperList {...baseProps} papers={papers} />);
      const wrapper = getWrapper();
      Object.defineProperty(wrapper, "clientWidth", {
        configurable: true,
        value: 1000,
      });
      act(() => {
        for (const observer of observers) observer.trigger();
      });

      expect(screen.getByText("Venue")).toBeInTheDocument();
      expect(screen.getByText("arXiv:2401.12345")).toBeInTheDocument();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});

describe("PaperList inline title line", () => {
  it("renders translated title and labels inline in a single title line", () => {
    const papers: Paper[] = [
      {
        ...makePaper("p1"),
        title: "Original title",
        translated_title: "Translated title",
        labels: ["alpha", "beta"],
      },
    ];
    render(<PaperList {...baseProps} papers={papers} />);

    const row = screen.getByText("Original title").closest("tr") as HTMLElement;
    const titleCell = row.querySelector(".library-table-td-title") as HTMLElement;
    expect(titleCell).not.toBeNull();

    const titleLines = titleCell.querySelectorAll(".lib-title-line");
    expect(titleLines).toHaveLength(1);
    const line = titleLines[0] as HTMLElement;

    const ordered = Array.from(
      line.querySelectorAll(
        ".library-table-title-text, .library-table-title-translated, .item-label-badge",
      ),
    );
    expect(ordered.map((el) => el.textContent)).toEqual([
      "Original title",
      "Translated title",
      "alpha",
      "beta",
    ]);
    for (const el of ordered) {
      expect(line.contains(el)).toBe(true);
    }
  });

  it("keeps label click-to-filter and existing title-cell controls", async () => {
    const user = userEvent.setup();
    const onLabelClick = vi.fn();
    const onSelect = vi.fn();
    const papers: Paper[] = [
      {
        ...makePaper("p1"),
        title: "Labelled paper",
        translated_title: "Translated labelled paper",
        labels: ["paid"],
      },
    ];
    render(
      <PaperList
        {...baseProps}
        papers={papers}
        selectedKey={null}
        onSelect={onSelect}
        onLabelClick={onLabelClick}
        openTabKeys={new Set(["p1"])}
        labelColors={{ paid: "red" }}
      />,
    );

    const row = screen.getByText("Labelled paper").closest("tr") as HTMLElement;
    const titleCell = row.querySelector(".library-table-td-title") as HTMLElement;
    const line = titleCell.querySelector(".lib-title-line") as HTMLElement;
    expect(line).not.toBeNull();

    const badge = within(line).getByText("paid");
    expect(badge.className).toContain("label-color-red");

    await user.click(badge);
    expect(onLabelClick).toHaveBeenCalledTimes(1);
    expect(onLabelClick).toHaveBeenCalledWith("paid", expect.anything());
    expect(onSelect).not.toHaveBeenCalled();

    const starButton = row.querySelector(".star-btn");
    expect(starButton).not.toBeNull();
    expect(within(row).getByLabelText("Tab open")).toBeInTheDocument();
    expect(within(titleCell).getByText("Translated labelled paper")).toBeInTheDocument();
  });

  it("renders translate status indicators inline in the title line", () => {
    const papers: Paper[] = [
      { ...makePaper("p1"), title: "Pending paper" },
      { ...makePaper("p2"), title: "Active paper" },
    ];
    render(
      <PaperList
        {...baseProps}
        papers={papers}
        batchPendingKeys={new Set(["p1"])}
        batchActiveKeys={new Set(["p2"])}
      />,
    );

    const pendingRow = screen.getByText("Pending paper").closest("tr") as HTMLElement;
    const pendingLine = pendingRow.querySelector(".lib-title-line") as HTMLElement;
    expect(pendingLine).not.toBeNull();
    expect(within(pendingLine).getByText("Waiting...")).toBeInTheDocument();
    expect(within(pendingLine).getByText("Pending paper")).toBeInTheDocument();

    const activeRow = screen.getByText("Active paper").closest("tr") as HTMLElement;
    const activeLine = activeRow.querySelector(".lib-title-line") as HTMLElement;
    expect(activeLine).not.toBeNull();
    expect(within(activeLine).getByText("Translating...")).toBeInTheDocument();
    expect(within(activeLine).getByText("Active paper")).toBeInTheDocument();
  });
});

describe("PaperList label badge colours", () => {
  it("paints a badge with the label's persisted colour", () => {
    const papers: Paper[] = [
      { ...makePaper("p1"), title: "Paid paper", labels: ["paid"] },
    ];
    render(
      <PaperList {...baseProps} papers={papers} labelColors={{ paid: "red" }} />,
    );

    const badge = screen.getByText("paid");
    expect(badge.className).toContain("label-color-red");
    expect(badge.className).not.toContain("label-color-blue");
  });

  it("falls back to blue when no badge colour is configured", () => {
    const papers: Paper[] = [
      { ...makePaper("p1"), title: "Paid paper", labels: ["paid"] },
    ];
    render(<PaperList {...baseProps} papers={papers} />);

    expect(screen.getByText("paid").className).toContain("label-color-blue");
  });
});

// ---------------------------------------------------------------------------
// Fixed-layout column widths
// ---------------------------------------------------------------------------

describe("PaperList fixed-layout columns", () => {
  it("renders a colgroup with one col per visible column", () => {
    const onCheckChange = vi.fn();
    const { rerender } = render(
      <PaperList {...baseProps} onCheckChange={onCheckChange} />,
    );

    const getCols = () => {
      const table = document.querySelector(".library-table") as HTMLElement;
      expect(table).not.toBeNull();
      return {
        cols: Array.from(table.querySelectorAll("colgroup col")) as HTMLElement[],
        headers: Array.from(table.querySelectorAll("thead th")),
      };
    };

    const library = getCols();
    // The default fallback width (600px, jsdom has no layout) keeps
    // num, checkbox, star, Title, Year, PDF, Notes — journal, added and
    // author give way so the columns that remain read clearly.
    expect(library.cols).toHaveLength(7);
    expect(library.cols).toHaveLength(library.headers.length);
    expect(library.headers.map((th) => th.textContent)).toEqual([
      "#",
      "",
      "",
      "Title",
      "Year",
      "PDF",
      "Notes",
    ]);
    for (const col of library.cols) {
      const width = parseInt(col.style.width, 10);
      expect(Number.isInteger(width)).toBe(true);
      expect(width).toBeGreaterThan(0);
    }

    rerender(
      <PaperList
        {...baseProps}
        onCheckChange={onCheckChange}
        showTrashActions
        onRestore={vi.fn()}
        onDeleteForever={vi.fn()}
      />,
    );

    const trash = getCols();
    // Trash keeps num, checkbox, star, Title, PDF, Notes and Actions.
    expect(trash.cols).toHaveLength(7);
    expect(trash.cols).toHaveLength(trash.headers.length);
    expect(
      trash.headers.some(
        (th) => th.getAttribute("aria-label") === "Actions",
      ),
    ).toBe(true);
  });

  it("skips the cells of dropped columns so rows match the header", () => {
    const papers: Paper[] = [
      {
        ...makePaper("p1"),
        title: "A paper",
        authors: ["Ada Lovelace"],
        year: 2024,
        journal: "Nature",
        added_at: "2024-01-02T03:04:00",
      },
    ];
    const { container } = render(
      <PaperList {...baseProps} papers={papers} />,
    );
    const headerCount = container.querySelectorAll("thead th").length;
    const rowCells = container.querySelectorAll("tbody tr td");

    expect(headerCount).toBe(7);
    expect(rowCells).toHaveLength(headerCount);
    expect(container.textContent).not.toContain("Nature");
    expect(container.textContent).toContain("2024");
  });

  it("updates col widths when the wrapper resizes", () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    const observers: {
      callback: ResizeObserverCallback;
      elements: Element[];
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];

    class MockResizeObserver {
      callback: ResizeObserverCallback;
      elements: Element[] = [];
      disconnect = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        observers.push(this);
      }

      observe(element: Element) {
        this.elements.push(element);
      }

      unobserve() {}

      trigger() {
        this.callback([], this as unknown as ResizeObserver);
      }
    }

    // test-setup defines ResizeObserver as writable but non-configurable.
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const view = render(<PaperList {...baseProps} />);
      const wrapper = getWrapper();

      const widths = () =>
        Array.from(
          document.querySelectorAll(".library-table colgroup col"),
        ).map((col) => parseInt((col as HTMLElement).style.width, 10));
      const total = () => widths().reduce((sum, width) => sum + width, 0);

      expect(total()).toBeGreaterThan(0);

      Object.defineProperty(wrapper, "clientWidth", {
        configurable: true,
        value: 1000,
      });
      act(() => {
        for (const observer of observers) observer.trigger();
      });
      expect(total()).toBe(1000);

      Object.defineProperty(wrapper, "clientWidth", {
        configurable: true,
        value: 1400,
      });
      act(() => {
        for (const observer of observers) observer.trigger();
      });
      expect(total()).toBe(1400);

      view.unmount();
      expect(observers.every((observer) => observer.disconnect.mock.calls.length > 0)).toBe(true);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
