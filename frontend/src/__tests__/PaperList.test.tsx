import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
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
