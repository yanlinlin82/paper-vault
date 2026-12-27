import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BatchLabelDialog from "../components/BatchLabelDialog";
import type { LabelInfo } from "../types";

const mockLabels: LabelInfo[] = [
  { name: "AI", count: 5, color: "blue", count_with_sub: 8 },
  { name: "AI/Deep Learning", count: 3, color: null, count_with_sub: 3 },
  { name: "Biology", count: 2, color: "green", count_with_sub: 2 },
  { name: "Chemistry", count: 1, color: null, count_with_sub: 1 },
];

vi.mock("../api", () => ({
  fetchLabels: vi.fn(),
  batchLabel: vi.fn(),
  createLabel: vi.fn(),
}));

import { fetchLabels, batchLabel, createLabel } from "../api";

describe("BatchLabelDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
  });

  it("renders the popover with label list", async () => {
    render(
      <BatchLabelDialog
        paperKeys={["key1", "key2"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText("Labels (2 papers)")).toBeInTheDocument();
    expect(screen.getByText("AI")).toBeInTheDocument();
    expect(screen.getByText("Biology")).toBeInTheDocument();
  });

  it("shows Apply button disabled when no changes", async () => {
    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    expect(screen.getByText("Apply")).toBeDisabled();
  });

  it("enables Apply after toggling a label", async () => {
    const user = userEvent.setup();
    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    // Click the AI checkbox
    const aiCheckbox = screen.getByRole("checkbox", { name: /AI$/ });
    await user.click(aiCheckbox);
    expect(screen.getByText("Apply")).toBeEnabled();
  });

  it("calls batchLabel with add operations on Apply", async () => {
    vi.mocked(batchLabel).mockResolvedValue(undefined);
    const onDone = vi.fn();
    const user = userEvent.setup();

    render(
      <BatchLabelDialog
        paperKeys={["key1", "key2"]}
        currentLabels={new Map()}
        onDone={onDone}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const aiCheckbox = screen.getByRole("checkbox", { name: /AI$/ });
    await user.click(aiCheckbox);
    await user.click(screen.getByText("Apply"));

    await waitFor(() => {
      expect(batchLabel).toHaveBeenCalledTimes(1);
      expect(batchLabel).toHaveBeenCalledWith([
        { key: "key1", label: "AI", action: "add" },
        { key: "key2", label: "AI", action: "add" },
      ]);
      expect(onDone).toHaveBeenCalledTimes(1);
    });
  });

  it("calls batchLabel with remove operations when unchecking", async () => {
    vi.mocked(batchLabel).mockResolvedValue(undefined);
    const onDone = vi.fn();
    const user = userEvent.setup();

    const currentLabels = new Map<string, string[]>([
      ["key1", ["AI"]],
      ["key2", ["AI"]],
    ]);

    render(
      <BatchLabelDialog
        paperKeys={["key1", "key2"]}
        currentLabels={currentLabels}
        onDone={onDone}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    // AI checkbox should be checked (all papers have it)
    const aiCheckbox = screen.getByRole("checkbox", { name: /AI$/ });
    expect(aiCheckbox).toBeChecked();
    // Uncheck to remove
    await user.click(aiCheckbox);
    await user.click(screen.getByText("Apply"));

    await waitFor(() => {
      expect(batchLabel).toHaveBeenCalledTimes(1);
      expect(batchLabel).toHaveBeenCalledWith([
        { key: "key1", label: "AI", action: "remove" },
        { key: "key2", label: "AI", action: "remove" },
      ]);
      expect(onDone).toHaveBeenCalledTimes(1);
    });
  });

  it("filters labels by search text", async () => {
    const user = userEvent.setup();
    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const input = screen.getByPlaceholderText("Filter or create label...");
    await user.type(input, "Bio");

    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.queryByText("AI")).not.toBeInTheDocument();
    expect(screen.queryByText("Chemistry")).not.toBeInTheDocument();
  });

  it("shows empty message when filter matches nothing", async () => {
    const user = userEvent.setup();
    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const input = screen.getByPlaceholderText("Filter or create label...");
    await user.type(input, "ZZZZ");

    expect(screen.getByText(/No labels matching "ZZZZ"/)).toBeInTheDocument();
  });

  it("creates a new label via pressing Enter with no matching labels", async () => {
    vi.mocked(createLabel).mockResolvedValue(undefined);
    // fetchLabels returns no match for "NewLabel" on first call
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
    const user = userEvent.setup();

    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const input = screen.getByPlaceholderText("Filter or create label...");
    await user.type(input, "NewLabel{Enter}");

    await waitFor(() => {
      expect(createLabel).toHaveBeenCalledWith("NewLabel");
    });
  });

  it("creates a new label via Create button", async () => {
    vi.mocked(createLabel).mockResolvedValue(undefined);
    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);
    const user = userEvent.setup();

    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const input = screen.getByPlaceholderText("Filter or create label...");
    await user.type(input, "NewLabel");
    await user.click(screen.getByText("Create"));

    await waitFor(() => {
      expect(createLabel).toHaveBeenCalledWith("NewLabel");
    });
  });

  it("closes via useEffect Escape handler", async () => {
    const onClose = vi.fn();

    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={onClose}
      />,
    );

    await screen.findByText("AI");
    // The useEffect Escape handler fires once; simulate it directly
    const event = new KeyboardEvent("keydown", { key: "Escape" });
    window.dispatchEvent(event);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows indeterminate state for mixed labels", async () => {
    const currentLabels = new Map<string, string[]>([
      ["key1", ["AI"]],
      ["key2", []],
    ]);

    render(
      <BatchLabelDialog
        paperKeys={["key1", "key2"]}
        currentLabels={currentLabels}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const aiCheckbox = screen.getByRole("checkbox", { name: /AI$/ });
    expect(aiCheckbox).toBePartiallyChecked();
  });

  it("shows an error and does not call onDone when batchLabel fails", async () => {
    vi.mocked(batchLabel).mockRejectedValue(new Error("network down"));
    const onDone = vi.fn();
    const user = userEvent.setup();

    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={onDone}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    await user.click(screen.getByRole("checkbox", { name: /AI$/ }));
    await user.click(screen.getByText("Apply"));

    expect(await screen.findByText("network down")).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText("Apply")).toBeEnabled();
  });

  it("disables buttons while saving and shows Applying...", async () => {
    vi.mocked(batchLabel).mockImplementation(
      () => new Promise(() => {}), // never resolves
    );
    const user = userEvent.setup();

    render(
      <BatchLabelDialog
        paperKeys={["key1"]}
        currentLabels={new Map()}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("AI");
    const aiCheckbox = screen.getByRole("checkbox", { name: /AI$/ });
    await user.click(aiCheckbox);
    await user.click(screen.getByText("Apply"));

    expect(screen.getByText("Applying...")).toBeInTheDocument();
    expect(screen.getByText("Applying...")).toBeDisabled();
  });
});
