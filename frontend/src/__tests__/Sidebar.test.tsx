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
  inboxUnreadCount: 0,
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

    // Inbox section
    expect(screen.getByText("Inbox")).toBeInTheDocument();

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

  it("calls onViewChange with 'inbox' when Inbox is clicked", async () => {
    const onViewChange = vi.fn();
    const user = userEvent.setup();

    render(
      <Sidebar
        {...defaultProps}
        inboxUnreadCount={3}
        onViewChange={onViewChange}
      />,
    );

    await user.click(screen.getByText("Inbox"));

    expect(onViewChange).toHaveBeenCalledWith("inbox");
  });

  it("shows inbox unread count badge when > 0", async () => {
    // Use a unique count value to avoid collisions with other stat values
    await renderAndSettle(<Sidebar {...defaultProps} inboxUnreadCount={7} />);

    expect(screen.getByText("7")).toBeInTheDocument();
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

  it("calls onCreateLabel when + button is clicked", async () => {
    const onCreateLabel = vi.fn();
    const user = userEvent.setup();

    render(<Sidebar {...defaultProps} onCreateLabel={onCreateLabel} />);

    await screen.findByText("AI");

    // Find the + button in the Labels section header
    const buttons = screen.getAllByText("+");
    await user.click(buttons[0]);

    expect(onCreateLabel).toHaveBeenCalledTimes(1);
  });

  it("shows active state for the current view label", async () => {
    // Test view="trash" makes Trash active
    render(<Sidebar {...defaultProps} view="trash" />);

    await screen.findByText("AI");

    // The active trash item should have class "sidebar-item active"
    const trashButton = screen.getByText("Trash").closest("button");
    expect(trashButton?.className).toContain("active");
  });
});
