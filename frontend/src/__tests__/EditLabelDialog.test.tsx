import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import EditLabelDialog from "../components/EditLabelDialog";
import type { LabelInfo } from "../types";

// Mock API module
vi.mock("../api", () => ({
  renameLabel: vi.fn(),
  updateLabelColor: vi.fn(),
  updateLabelTextColor: vi.fn(),
}));

import { renameLabel, updateLabelColor, updateLabelTextColor } from "../api";

const mockLabel: LabelInfo = {
  name: "AI/Deep Learning",
  count: 5,
  color: "blue",
};

const allLabels: LabelInfo[] = [
  mockLabel,
  { name: "AI/NLP", count: 3, color: "green" },
  { name: "Biology", count: 2, color: null },
];

describe("EditLabelDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the dialog with pre-filled values", () => {
    render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("Edit Label")).toBeInTheDocument();
    const nameInput = screen.getByDisplayValue("Deep Learning");
    expect(nameInput).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
    expect(screen.getByText("Save")).toBeInTheDocument();
  });

  it("calls onClose when clicking overlay", () => {
    const onClose = vi.fn();
    const { container } = render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={onClose}
      />,
    );

    // Click the dialog overlay (not the inner dialog)
    const overlay = container.querySelector(".dialog-overlay");
    expect(overlay).toBeInTheDocument();
    fireEvent.click(overlay!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls renameLabel and updateLabelColor on save with changed values", async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    // Change the leaf name
    const input = screen.getByDisplayValue("Deep Learning");
    await user.clear(input);
    await user.type(input, "Computer Vision");

    // Change parent to "AI"
    const select = screen.getByRole("combobox");
    await user.selectOptions(select, "AI/NLP");

    // Click a different color (red)
    const redDot = screen.getByTitle("red");
    await user.click(redDot);

    // Save
    await user.click(screen.getByText("Save"));

    expect(renameLabel).toHaveBeenCalledWith(
      "AI/Deep Learning",
      "AI/NLP/Computer Vision",
    );
    expect(updateLabelColor).toHaveBeenCalledWith(
      "AI/NLP/Computer Vision",
      "red",
    );
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not call renameLabel when name unchanged", async () => {
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    await user.click(screen.getByText("Save"));
    expect(renameLabel).not.toHaveBeenCalled();
    expect(updateLabelColor).not.toHaveBeenCalled();
  });

  it("saves the row text color without touching the badge color", async () => {
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    await user.click(screen.getByTitle("red row text"));
    await user.click(screen.getByText("Save"));

    expect(updateLabelTextColor).toHaveBeenCalledWith("AI/Deep Learning", "red");
    expect(updateLabelColor).not.toHaveBeenCalled();
  });

  it("clears the row text color", async () => {
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={{ ...mockLabel, text_color: "red" }}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    await user.click(screen.getByTitle("No row text color"));
    await user.click(screen.getByText("Save"));

    expect(updateLabelTextColor).toHaveBeenCalledWith("AI/Deep Learning", null);
  });

  it("leaves the row text color alone when it did not change", async () => {
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={{ ...mockLabel, text_color: "red" }}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    await user.click(screen.getByText("Save"));

    expect(updateLabelTextColor).not.toHaveBeenCalled();
  });

  it("disables Save button when name is empty", () => {
    render(
      <EditLabelDialog
        label={{ ...mockLabel, name: "AI/" }}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("Save")).toBeDisabled();
  });

  it("shows error message when renameLabel rejects", async () => {
    vi.mocked(renameLabel).mockRejectedValueOnce(new Error("Name conflict"));
    const user = userEvent.setup();

    render(
      <EditLabelDialog
        label={mockLabel}
        allLabels={allLabels}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    const input = screen.getByDisplayValue("Deep Learning");
    await user.clear(input);
    await user.type(input, "Renamed");
    await user.click(screen.getByText("Save"));

    expect(await screen.findByText("Name conflict")).toBeInTheDocument();
  });
});
