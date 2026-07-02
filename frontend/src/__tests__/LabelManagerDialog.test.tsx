import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LabelManagerDialog from "../components/LabelManagerDialog";
import type { LabelInfo } from "../types";

vi.mock("../api", () => ({
  fetchLabels: vi.fn(),
  deleteLabel: vi.fn(),
}));

import { fetchLabels, deleteLabel } from "../api";

const mockLabels: LabelInfo[] = [
  { name: "AI", count: 5, color: "blue" },
  { name: "Biology", count: 3, color: "green" },
  { name: "Chemistry", count: 2, color: null },
];

describe("LabelManagerDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows "Loading..." initially', () => {
    // Never resolve so loading stays visible
    vi.mocked(fetchLabels).mockReturnValue(new Promise(() => {}));

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("shows labels after fetch resolves", async () => {
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    // Wait for loading to finish and labels to appear
    expect(await screen.findByText("AI")).toBeInTheDocument();
    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.getByText("Chemistry")).toBeInTheDocument();

    // Verify color dot classes — each row has a .sidebar-label-dot
    const editButtons = screen.getAllByTitle("Edit label");
    expect(editButtons).toHaveLength(3);

    const aiDot = editButtons[0]
      .closest("div")!
      .querySelector(".sidebar-label-dot");
    expect(aiDot).toHaveClass("label-color-blue");

    const bioDot = editButtons[1]
      .closest("div")!
      .querySelector(".sidebar-label-dot");
    expect(bioDot).toHaveClass("label-color-green");

    // Verify counts are displayed
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it('shows "No labels yet" when empty array', async () => {
    vi.mocked(fetchLabels).mockResolvedValue([]);

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    expect(await screen.findByText("No labels yet.")).toBeInTheDocument();
  });

  it("filter input filters labels by name (case-insensitive)", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    // Wait for labels to render
    await screen.findByText("AI");
    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.getByText("Chemistry")).toBeInTheDocument();

    // Type in filter
    const filterInput = screen.getByPlaceholderText("Filter labels...");
    await user.type(filterInput, "bio");

    // Biology should remain (case-insensitive match)
    expect(screen.getByText("Biology")).toBeInTheDocument();

    // AI and Chemistry should be filtered out
    expect(screen.queryByText("AI")).not.toBeInTheDocument();
    expect(screen.queryByText("Chemistry")).not.toBeInTheDocument();
  });

  it("clicking edit button opens EditLabelDialog", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    // Wait for labels
    await screen.findByText("AI");

    // Click the first edit button
    const editButtons = screen.getAllByTitle("Edit label");
    await user.click(editButtons[0]);

    // EditLabelDialog should appear with "Edit Label" title
    expect(screen.getByText("Edit Label")).toBeInTheDocument();
  });

  it("delete button shows confirm, then calls deleteLabel + reload + onChanged", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
    vi.mocked(deleteLabel).mockResolvedValue(undefined);

    // Mock window.confirm to return true
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<LabelManagerDialog onClose={() => {}} onChanged={onChanged} />);

    // Wait for labels to render
    await screen.findByText("AI");

    // Click the delete button for "AI" (first delete button by title)
    const deleteButtons = screen.getAllByTitle("Delete label");
    await user.click(deleteButtons[0]);

    // Confirm was called with the label name
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('"AI"'));

    // deleteLabel was called
    expect(deleteLabel).toHaveBeenCalledWith("AI");

    // fetchLabels is called again (reload) + onChanged
    expect(fetchLabels).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);

    confirmSpy.mockRestore();
  });

  it("error state shows error message with Retry button", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchLabels).mockRejectedValue(new Error("Network error"));

    render(<LabelManagerDialog onClose={() => {}} onChanged={() => {}} />);

    // Wait for the error message to appear
    expect(
      await screen.findByText("Failed to load labels"),
    ).toBeInTheDocument();

    // Retry button should be present
    const retryButton = screen.getByText("Retry");
    expect(retryButton).toBeInTheDocument();

    // Click Retry — fetchLabels should be called again
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
    await user.click(retryButton);

    await waitFor(() => {
      expect(fetchLabels).toHaveBeenCalledTimes(2);
    });

    // After successful retry, labels should appear
    expect(await screen.findByText("AI")).toBeInTheDocument();
  });

  it("clicking overlay calls onClose", async () => {
    const onClose = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
    const user = userEvent.setup();

    const { container } = render(
      <LabelManagerDialog onClose={onClose} onChanged={() => {}} />,
    );

    // Wait for render
    await screen.findByText("AI");

    // Click the dialog overlay (not the inner dialog)
    const overlay = container.querySelector(".dialog-overlay")!;
    await user.click(overlay);

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
