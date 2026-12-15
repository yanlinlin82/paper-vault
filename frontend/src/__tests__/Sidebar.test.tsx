import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Sidebar from "../components/Sidebar";

/** Render and flush async effects so act() warnings don't appear. */
async function renderAndSettle(jsx: React.ReactElement) {
  render(jsx);
  await waitFor(() => {});
}
import type { Stats } from "../types";

vi.mock("../api", () => ({
  fetchLabels: vi.fn().mockResolvedValue([
    { name: "AI", count: 5, color: "blue", count_with_sub: 8 },
    { name: "AI/Deep Learning", count: 3, color: null, count_with_sub: 3 },
    { name: "Biology", count: 2, color: "green", count_with_sub: 2 },
  ]),
  createLabel: vi.fn(),
  renameLabel: vi.fn(),
  updateLabelColor: vi.fn(),
  updateLabelTextColor: vi.fn(),
  deleteLabel: vi.fn(),
  addPaperLabel: vi.fn(),
}));

import { fetchLabels } from "../api";

const mockStats: Stats = {
  total: 25,
  by_type: { article: 15, book: 10 },
  by_year: { "2024": 10, "2023": 8, "2022": 7 },
  starred: 4,
  unlabeled: 2,
  recent_added: 3,
  recent_read: 1,
};

const defaultProps = {
  stats: mockStats,
  view: "library" as const,
  trashCount: 0,
  filterYear: null as string | null,
  filterType: null as string | null,
  filterLabel: [] as string[],
  filterPreset: null as string | null,
  onFilterYear: vi.fn(),
  onFilterType: vi.fn(),
  onFilterLabel: vi.fn(),
  onFilterPreset: vi.fn(),
  onViewChange: vi.fn(),
};

describe("Sidebar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("renders label tree structure (parent AI with child Deep Learning, and Biology)", async () => {
    render(<Sidebar {...defaultProps} />);

    expect(await screen.findByText("AI")).toBeInTheDocument();
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
    expect(screen.getByText("Biology")).toBeInTheDocument();
  });

  it("label items show count_with_sub number", async () => {
    render(<Sidebar {...defaultProps} />);

    // AI count = 8 (count_with_sub) — unique value
    expect(await screen.findByText("8")).toBeInTheDocument();

    // Biology count = 2 and Deep Learning count = 3 may also appear in stats
    // (unlabeled=2, recent_added=3), so use getAllByText and check counts
    expect(screen.getAllByText("2").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("3").length).toBeGreaterThanOrEqual(1);

    // Verify the actual label names are rendered
    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
  });

  it("clicking a label calls onFilterLabel", async () => {
    const onFilterLabel = vi.fn();
    const onViewChange = vi.fn();
    const user = userEvent.setup();

    render(
      <Sidebar
        {...defaultProps}
        onFilterLabel={onFilterLabel}
        onViewChange={onViewChange}
      />,
    );

    await screen.findByText("AI");
    await user.click(screen.getByText("AI"));

    expect(onViewChange).toHaveBeenCalledWith("library");
    expect(onFilterLabel).toHaveBeenCalledWith("AI");
  });

  it("shows sidebar sections with stats", async () => {
    render(<Sidebar {...defaultProps} />);

    // Library section with stats
    expect(await screen.findByText("All Papers")).toBeInTheDocument();
    expect(screen.getByText("25")).toBeInTheDocument(); // total — unique
    expect(screen.getByText("Starred")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument(); // starred — unique
    expect(screen.getByText("Recent Added")).toBeInTheDocument();
    expect(screen.getByText("Recent Read")).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument(); // recent_read — unique
    expect(screen.getByText("Trash")).toBeInTheDocument();

    // Calendar section
    expect(screen.getByText("Calendar")).toBeInTheDocument();

    // Labels section
    expect(screen.getByText("Labels")).toBeInTheDocument();

    // Unlabeled with stats
    expect(screen.getByText("Unlabeled")).toBeInTheDocument();

    // "3" and "2" appear both as stats and label counts, so use getAllByText
    expect(screen.getAllByText("2").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("3").length).toBeGreaterThanOrEqual(1);
  });

  it("switches count display when labelIncludeSub changes", async () => {
    // With labelIncludeSub=false, AI should show directCount (5) instead of count_with_sub (8)
    render(<Sidebar {...defaultProps} labelIncludeSub={false} />);

    // AI directCount is 5, which is different from count_with_sub (8)
    expect(await screen.findByText("5")).toBeInTheDocument();
    expect(screen.queryByText("8")).not.toBeInTheDocument();
  });

  it("calls onViewChange with 'trash' when Trash is clicked", async () => {
    const onViewChange = vi.fn();
    const user = userEvent.setup();

    render(
      <Sidebar {...defaultProps} trashCount={2} onViewChange={onViewChange} />,
    );

    await user.click(screen.getByText("Trash"));

    expect(onViewChange).toHaveBeenCalledWith("trash");
  });

  it("calls onViewChange with 'calendar' when Calendar is clicked", async () => {
    const onViewChange = vi.fn();
    const user = userEvent.setup();

    render(<Sidebar {...defaultProps} onViewChange={onViewChange} />);

    await user.click(screen.getByText("Calendar"));

    expect(onViewChange).toHaveBeenCalledWith("calendar");
  });

  it("does not render Inbox or Archived entries", async () => {
    await renderAndSettle(<Sidebar {...defaultProps} />);

    expect(screen.queryByText("Inbox")).toBeNull();
    expect(screen.queryByText("Archived")).toBeNull();

    // Library navigation remains available
    expect(screen.getByText("All Papers")).toBeInTheDocument();
    expect(screen.getByText("Starred")).toBeInTheDocument();
    expect(screen.getByText("Recent Added")).toBeInTheDocument();
    expect(screen.getByText("Recent Read")).toBeInTheDocument();
    expect(screen.getByText("Trash")).toBeInTheDocument();
    expect(screen.getByText("Calendar")).toBeInTheDocument();
    expect(screen.getByText("Labels")).toBeInTheDocument();
  });

  it("shows trash count badge when > 0", async () => {
    await renderAndSettle(<Sidebar {...defaultProps} trashCount={9} />);

    expect(screen.getByText("9")).toBeInTheDocument();
  });

  it("shows 'No labels yet' when labels list is empty", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce([]);
    render(<Sidebar {...defaultProps} />);

    expect(await screen.findByText("No labels yet")).toBeInTheDocument();
  });

  it("calls onCreateLabel when the Create label action is clicked", async () => {
    const onCreateLabel = vi.fn();
    const user = userEvent.setup();

    render(<Sidebar {...defaultProps} onCreateLabel={onCreateLabel} />);

    await screen.findByText("AI");

    await user.click(screen.getByRole("button", { name: "Create label" }));

    expect(onCreateLabel).toHaveBeenCalledTimes(1);
  });

  it("renders legible SVG icons with tooltips and accessible names for all Labels header actions", async () => {
    render(
      <Sidebar
        {...defaultProps}
        onManageLabels={vi.fn()}
        onCreateLabel={vi.fn()}
      />,
    );

    await screen.findByText("AI");

    const names = [
      "Expand all",
      "Collapse all",
      "Manage labels",
      "Create label",
    ];
    const svgContents: string[] = [];

    for (const name of names) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("title")).toBe(name);
      expect(button.getAttribute("aria-label")).toBe(name);
      expect(button.getAttribute("type")).toBe("button");
      expect(button.hasAttribute("style")).toBe(false);

      const svg = button.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(Number(svg?.getAttribute("width"))).toBeGreaterThanOrEqual(14);
      expect(Number(svg?.getAttribute("height"))).toBeGreaterThanOrEqual(14);
      expect(
        svg!.querySelectorAll("path, line, polyline, polygon, rect, circle")
          .length,
      ).toBeGreaterThan(0);
      svgContents.push(svg!.innerHTML);
    }

    expect(new Set(svgContents).size).toBe(names.length);

    const labelsTitle = screen.getByText("Labels").closest(
      ".sidebar-section-title",
    ) as HTMLElement;
    for (const glyph of ["\u229E", "\u229F", "\u2699", "+"]) {
      expect(labelsTitle.textContent).not.toContain(glyph);
    }
  });

  it("calls each Labels header action without collapsing the section and keeps Manage labels conditional", async () => {
    const onManageLabels = vi.fn();
    const onCreateLabel = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <Sidebar
        {...defaultProps}
        onManageLabels={onManageLabels}
        onCreateLabel={onCreateLabel}
      />,
    );

    await screen.findByText("Deep Learning");

    await user.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.queryByText("Deep Learning")).not.toBeInTheDocument();
    expect(screen.getByTitle("Collapse Labels")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
    expect(screen.getByTitle("Collapse Labels")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Manage labels" }));
    expect(onManageLabels).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle("Collapse Labels")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create label" }));
    expect(onCreateLabel).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle("Collapse Labels")).toBeInTheDocument();

    rerender(<Sidebar {...defaultProps} />);
    expect(
      screen.queryByRole("button", { name: "Manage labels" }),
    ).not.toBeInTheDocument();
  });

  it("collapse all hides sub-labels and expand all brings them back", async () => {
    render(<Sidebar {...defaultProps} />);

    expect(await screen.findByText("Deep Learning")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Collapse all"));
    expect(screen.queryByText("Deep Learning")).not.toBeInTheDocument();
    // Top-level labels stay visible
    expect(screen.getByText("AI")).toBeInTheDocument();
    expect(screen.getByText("Biology")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Expand all"));
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
  });

  it("expand all also re-opens the collapsed Labels section", async () => {
    render(<Sidebar {...defaultProps} />);
    await screen.findByText("Deep Learning");

    fireEvent.click(screen.getByTitle("Collapse Labels"));
    expect(screen.queryByText("Deep Learning")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Expand all"));
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
  });

  it("context menu collapses and expands a whole subtree", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce([
      { name: "AI", count: 5, color: "blue", count_with_sub: 8 },
      { name: "AI/Deep Learning", count: 3, color: null, count_with_sub: 3 },
      {
        name: "AI/Deep Learning/CNN",
        count: 1,
        color: null,
        count_with_sub: 1,
      },
    ]);
    render(<Sidebar {...defaultProps} />);

    const aiRow = (await screen.findByText("AI")).closest(
      ".sidebar-tree-item",
    ) as HTMLElement;
    expect(screen.getByText("CNN")).toBeInTheDocument();

    // Collapse the whole AI subtree (deepest level disappears too)
    fireEvent.contextMenu(aiRow);
    fireEvent.click(screen.getByText("Collapse all below"));
    expect(screen.queryByText("Deep Learning")).not.toBeInTheDocument();
    expect(screen.queryByText("CNN")).not.toBeInTheDocument();

    // Expand it again: both levels come back in one click
    fireEvent.contextMenu(
      screen.getByText("AI").closest(".sidebar-tree-item") as HTMLElement,
    );
    fireEvent.click(screen.getByText("Expand all below"));
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
    expect(screen.getByText("CNN")).toBeInTheDocument();
  });

  it("hides the Unlabeled node when no paper lacks a label", async () => {
    render(
      <Sidebar {...defaultProps} stats={{ ...mockStats, unlabeled: 0 }} />,
    );

    expect(await screen.findByText("AI")).toBeInTheDocument();
    expect(screen.queryByText("Unlabeled")).not.toBeInTheDocument();
  });

  it("hides the Unlabeled node when stats are unavailable", async () => {
    render(<Sidebar {...defaultProps} stats={null} />);

    expect(await screen.findByText("AI")).toBeInTheDocument();
    expect(screen.queryByText("Unlabeled")).not.toBeInTheDocument();
  });

  it("does not offer subtree collapse for a leaf label", async () => {
    render(<Sidebar {...defaultProps} />);

    const biology = (await screen.findByText("Biology")).closest(
      ".sidebar-tree-item",
    ) as HTMLElement;
    fireEvent.contextMenu(biology);

    expect(screen.queryByText("Collapse all below")).not.toBeInTheDocument();
    expect(screen.queryByText("Expand all below")).not.toBeInTheDocument();
  });

  it("shows active state for the current view label", async () => {
    // Test view="trash" makes Trash active
    render(<Sidebar {...defaultProps} view="trash" />);

    await screen.findByText("AI");

    // The active trash item should have class "sidebar-item active"
    const trashButton = screen.getByText("Trash").closest("button");
    expect(trashButton?.className).toContain("active");
  });

  it("refetches labels when labelsRefreshKey changes", async () => {
    const { rerender } = render(
      <Sidebar {...defaultProps} labelsRefreshKey={0} />,
    );

    await waitFor(() => {
      expect(vi.mocked(fetchLabels)).toHaveBeenCalledTimes(1);
    });

    rerender(<Sidebar {...defaultProps} labelsRefreshKey={1} />);

    await waitFor(() => {
      expect(vi.mocked(fetchLabels)).toHaveBeenCalledTimes(2);
    });
  });

  it("clicking labels toggles them without clearing other active conditions", async () => {
    const user = userEvent.setup();
    const onFilterLabel = vi.fn();
    const onFilterYear = vi.fn();
    const onFilterType = vi.fn();
    const onFilterPreset = vi.fn();
    const onViewChange = vi.fn();
    const onShowLibraryKeepingFilters = vi.fn();
    const onRefreshPapers = vi.fn();

    render(
      <Sidebar
        {...defaultProps}
        view="calendar"
        filterLabel={["AI"]}
        filterYear="2024"
        filterType="article"
        filterPreset="starred"
        onFilterLabel={onFilterLabel}
        onFilterYear={onFilterYear}
        onFilterType={onFilterType}
        onFilterPreset={onFilterPreset}
        onViewChange={onViewChange}
        onShowLibraryKeepingFilters={onShowLibraryKeepingFilters}
        onRefreshPapers={onRefreshPapers}
      />,
    );

    await screen.findByText("Biology");
    await user.click(screen.getByText("Biology"));

    expect(onFilterLabel).toHaveBeenCalledWith("Biology");
    expect(onShowLibraryKeepingFilters).toHaveBeenCalledTimes(1);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(onFilterYear).not.toHaveBeenCalled();
    expect(onFilterType).not.toHaveBeenCalled();
    expect(onFilterPreset).not.toHaveBeenCalled();
    expect(onRefreshPapers).not.toHaveBeenCalled();

    // Clicking an already-active label still toggles through onFilterLabel
    // instead of short-circuiting to a refresh.
    await user.click(screen.getByText("AI"));

    expect(onFilterLabel).toHaveBeenLastCalledWith("AI");
    expect(onShowLibraryKeepingFilters).toHaveBeenCalledTimes(2);
    expect(onRefreshPapers).not.toHaveBeenCalled();
  });

  it("clicking a preset toggles it without clearing other active conditions", async () => {
    const user = userEvent.setup();
    const onFilterLabel = vi.fn();
    const onFilterYear = vi.fn();
    const onFilterType = vi.fn();
    const onFilterPreset = vi.fn();
    const onViewChange = vi.fn();
    const onShowLibraryKeepingFilters = vi.fn();

    render(
      <Sidebar
        {...defaultProps}
        view="library"
        filterLabel={["AI"]}
        filterYear="2024"
        filterType="article"
        filterPreset="starred"
        onFilterLabel={onFilterLabel}
        onFilterYear={onFilterYear}
        onFilterType={onFilterType}
        onFilterPreset={onFilterPreset}
        onViewChange={onViewChange}
        onShowLibraryKeepingFilters={onShowLibraryKeepingFilters}
      />,
    );

    await screen.findByText("AI");
    const starredButton = screen.getByText("Starred").closest("button");
    expect(starredButton?.className).toContain("active");

    await user.click(screen.getByText("Starred"));

    expect(onFilterPreset).toHaveBeenCalledWith("starred");
    expect(onShowLibraryKeepingFilters).toHaveBeenCalledTimes(1);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(onFilterYear).not.toHaveBeenCalled();
    expect(onFilterType).not.toHaveBeenCalled();
    expect(onFilterLabel).not.toHaveBeenCalled();

    await user.click(screen.getByText("Recent Added"));

    expect(onFilterPreset).toHaveBeenLastCalledWith("recent_added");
    expect(onFilterYear).not.toHaveBeenCalled();
    expect(onFilterType).not.toHaveBeenCalled();
    expect(onFilterLabel).not.toHaveBeenCalled();
  });
});
