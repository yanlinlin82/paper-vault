import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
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
