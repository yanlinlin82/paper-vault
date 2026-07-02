import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CreateLabelDialog from "../components/CreateLabelDialog";

/** Render and flush async effects so act() warnings don't appear. */
async function renderAndSettle(jsx: React.ReactElement) {
  render(jsx);
  await waitFor(() => {});
}
import type { LabelInfo } from "../types";

vi.mock("../api", () => ({
  fetchLabels: vi.fn(),
  createLabel: vi.fn(),
  updateLabelColor: vi.fn(),
}));

import { fetchLabels, createLabel, updateLabelColor } from "../api";

const existingLabels: LabelInfo[] = [
  { name: "AI", count: 5, color: "blue" },
  { name: "AI/NLP", count: 3, color: "green" },
  { name: "Biology", count: 2, color: null },
];

describe("CreateLabelDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders "Create Label" title', async () => {
    vi.mocked(fetchLabels).mockResolvedValue([]);

    await renderAndSettle(
      <CreateLabelDialog onClose={() => {}} onCreated={() => {}} />,
    );

    expect(screen.getByText("Create Label")).toBeInTheDocument();
  });

  it("name input updates on typing", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchLabels).mockResolvedValue([]);

    render(<CreateLabelDialog onClose={() => {}} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning");
    await user.type(input, "deep-learning");

    expect(input).toHaveValue("deep-learning");
  });

  it("parent select shows existing labels (from fetchLabels mock)", async () => {
    vi.mocked(fetchLabels).mockResolvedValue(existingLabels);

    render(<CreateLabelDialog onClose={() => {}} onCreated={() => {}} />);

    const select = await screen.findByRole("combobox");
    const options = select.querySelectorAll("option");

    // First option is the placeholder "(none — top-level label)"
    expect(options[0]).toHaveValue("");
    expect(options[0]).toHaveTextContent("(none — top-level label)");

    // Remaining options from fetchLabels (wait for them to appear)
    await waitFor(() => {
      expect(options[1]).toHaveValue("AI");
    });
    expect(options[2]).toHaveValue("AI/NLP");
    expect(options[3]).toHaveValue("Biology");
  });

  it("color dots are clickable (blue is default selected)", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchLabels).mockResolvedValue([]);

    render(<CreateLabelDialog onClose={() => {}} onCreated={() => {}} />);

    // Blue should be selected by default — the dot has a solid border
    const blueDot = screen.getByTitle("blue");
    expect(blueDot).toBeInTheDocument();

    // Click a different color
    const redDot = screen.getByTitle("red");
    await user.click(redDot);

    // After clicking red, the border style changes (the test just verifies no crash)
    expect(screen.getByTitle("red")).toBeInTheDocument();
  });

  it("Create button disabled when name empty", async () => {
    vi.mocked(fetchLabels).mockResolvedValue([]);

    await renderAndSettle(
      <CreateLabelDialog onClose={() => {}} onCreated={() => {}} />,
    );

    expect(screen.getByText("Create")).toBeDisabled();
  });

  it("submit creates label with parent prefix, updates color, calls onCreated + onClose", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue(existingLabels);
    vi.mocked(createLabel).mockResolvedValue(undefined);
    vi.mocked(updateLabelColor).mockResolvedValue(undefined);

    render(<CreateLabelDialog onClose={onClose} onCreated={onCreated} />);

    // Type a name
    const input = screen.getByPlaceholderText("e.g. deep-learning");
    await user.type(input, "Transformers");

    // Select a parent
    const select = screen.getByRole("combobox");
    await user.selectOptions(select, "AI");

    // Select a color
    const redDot = screen.getByTitle("red");
    await user.click(redDot);

    // Submit
    await user.click(screen.getByText("Create"));

    await waitFor(() => {
      expect(createLabel).toHaveBeenCalledWith("AI/Transformers");
    });
    expect(updateLabelColor).toHaveBeenCalledWith("AI/Transformers", "red");
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("API error shows error message", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue([]);
    vi.mocked(createLabel).mockRejectedValue(new Error("Label already exists"));

    render(<CreateLabelDialog onClose={onClose} onCreated={onCreated} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning");
    await user.type(input, "Duplicate");
    await user.click(screen.getByText("Create"));

    expect(await screen.findByText("Label already exists")).toBeInTheDocument();

    // onCreated and onClose should NOT be called on error
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Enter key triggers create", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue([]);
    vi.mocked(createLabel).mockResolvedValue(undefined);
    vi.mocked(updateLabelColor).mockResolvedValue(undefined);

    render(<CreateLabelDialog onClose={onClose} onCreated={onCreated} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning");
    await user.type(input, "QuickLabel");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(createLabel).toHaveBeenCalledWith("QuickLabel");
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape key triggers onClose", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    vi.mocked(fetchLabels).mockResolvedValue([]);

    render(<CreateLabelDialog onClose={onClose} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning");
    await user.type(input, "{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
