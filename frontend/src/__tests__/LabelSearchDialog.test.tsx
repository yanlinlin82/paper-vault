import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LabelSearchDialog from "../components/LabelSearchDialog";

/** Render and flush async effects so act() warnings don't appear. */
async function renderAndSettle(
  jsx: React.ReactElement,
): Promise<{ container: HTMLElement }> {
  const result = render(jsx);
  await waitFor(() => {});
  return result;
}
import type { LabelInfo } from "../types";

vi.mock("../api", () => ({
  fetchLabels: vi.fn(),
}));

import { fetchLabels } from "../api";

const mockLabels: LabelInfo[] = [
  { name: "AI", count: 5, color: "blue", count_with_sub: 8 },
  { name: "AI/Deep Learning", count: 3, color: null, count_with_sub: 3 },
  { name: "Biology", count: 2, color: "green", count_with_sub: 2 },
  { name: "Chemistry", count: null as unknown as number, color: null },
];

describe("LabelSearchDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows 'Jump to Label' title and search input", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce([]);
    await renderAndSettle(
      <LabelSearchDialog onSelect={() => {}} onClose={() => {}} />,
    );

    expect(screen.getByText("Jump to Label")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Type to filter labels..."),
    ).toBeInTheDocument();
  });

  it("fetches labels on mount and renders them", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    render(<LabelSearchDialog onSelect={() => {}} onClose={() => {}} />);

    expect(await screen.findByText("AI")).toBeInTheDocument();
    expect(screen.getByText("AI/Deep Learning")).toBeInTheDocument();
    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.getByText("Chemistry")).toBeInTheDocument();
  });

  it("typing filters the label list (case-insensitive)", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const user = userEvent.setup();
    render(<LabelSearchDialog onSelect={() => {}} onClose={() => {}} />);

    await screen.findByText("AI");

    const input = screen.getByPlaceholderText("Type to filter labels...");
    await user.type(input, "bio");

    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.queryByText("AI")).not.toBeInTheDocument();
    expect(screen.queryByText("Chemistry")).not.toBeInTheDocument();
  });

  it("clicking a label calls onSelect with that label name", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<LabelSearchDialog onSelect={onSelect} onClose={() => {}} />);

    await screen.findByText("Biology");
    await user.click(screen.getByText("Biology"));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("Biology");
  });

  it("shows count badge when label.count is not null", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    render(<LabelSearchDialog onSelect={() => {}} onClose={() => {}} />);

    await screen.findByText("AI");

    // Labels with count should show the count value
    expect(screen.getByText("5")).toBeInTheDocument(); // AI count
    expect(screen.getByText("3")).toBeInTheDocument(); // AI/Deep Learning count
    expect(screen.getByText("2")).toBeInTheDocument(); // Biology count

    // Chemistry has count=null, so no count badge
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("ArrowDown/ArrowUp change highlight index, Enter selects highlighted", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const onSelect = vi.fn();
    render(<LabelSearchDialog onSelect={onSelect} onClose={() => {}} />);

    await screen.findByText("AI");

    const input = screen.getByPlaceholderText("Type to filter labels...");

    // ArrowDown twice to move from index 0 (AI) to index 2 (Biology)
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });

    // Enter should select index 2 (Biology)
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("Biology");
  });

  it("ArrowUp does not go below 0", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const onSelect = vi.fn();
    render(<LabelSearchDialog onSelect={onSelect} onClose={() => {}} />);

    await screen.findByText("AI");

    const input = screen.getByPlaceholderText("Type to filter labels...");

    // ArrowUp at index 0 should stay at 0, then Enter selects AI
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("AI");
  });

  it("Escape calls onClose", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const onClose = vi.fn();
    render(<LabelSearchDialog onSelect={() => {}} onClose={onClose} />);

    await screen.findByText("AI");

    const input = screen.getByPlaceholderText("Type to filter labels...");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows 'No matching labels' when filter has no matches", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce(mockLabels);
    const user = userEvent.setup();
    render(<LabelSearchDialog onSelect={() => {}} onClose={() => {}} />);

    await screen.findByText("AI");

    const input = screen.getByPlaceholderText("Type to filter labels...");
    await user.type(input, "zzzzz");

    expect(screen.getByText("No matching labels")).toBeInTheDocument();
  });

  it("shows 'No labels found' when no labels exist and no query", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce([]);
    render(<LabelSearchDialog onSelect={() => {}} onClose={() => {}} />);

    expect(await screen.findByText("No labels found")).toBeInTheDocument();
  });

  it("clicking overlay calls onClose", async () => {
    vi.mocked(fetchLabels).mockResolvedValueOnce([]);
    const onClose = vi.fn();
    const { container } = await renderAndSettle(
      <LabelSearchDialog onSelect={() => {}} onClose={onClose} />,
    );

    // Click the overlay (first child of the returned fragment)
    fireEvent.click(container.firstChild as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
