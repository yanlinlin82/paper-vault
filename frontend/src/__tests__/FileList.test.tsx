import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import FileList, { fileTypeLabel } from "../components/FileList";
import type { FileListProps } from "../components/FileList";
import type { FileInfo } from "../types";

const files: FileInfo[] = [
  { name: "paper.pdf", size: 2048, display_name: "Main PDF" },
  { name: "supp.zip", size: 512, description: "Supplementary data" },
  { name: "figure.png", size: 100 },
];

function setup(overrides: Partial<FileListProps> = {}) {
  const props: FileListProps = {
    files,
    activeFile: null,
    onSelect: vi.fn(),
    onSaveMeta: vi.fn().mockResolvedValue(undefined),
    onShowFile: vi.fn(),
    onOpen: vi.fn(),
    onSetDefault: vi.fn().mockResolvedValue(undefined),
    onMove: vi.fn(),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<FileList {...props} />);
  return props;
}

describe("fileTypeLabel", () => {
  it("maps extensions to short tags", () => {
    expect(fileTypeLabel("a.pdf")).toBe("PDF");
    expect(fileTypeLabel("a.PNG")).toBe("IMG");
    expect(fileTypeLabel("a.zip")).toBe("ZIP");
    expect(fileTypeLabel("a.txt")).toBe("FILE");
  });
});

describe("FileList", () => {
  it("renders the empty hint for an empty list", () => {
    setup({ files: [] });

    expect(screen.getByText("No files yet.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("labels the first PDF as the default and the active file as viewing", () => {
    setup({ activeFile: "paper.pdf" });

    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("Viewing")).toBeInTheDocument();
    expect(screen.getByText("Main PDF")).toBeInTheDocument();
    expect(screen.getAllByText("supp.zip")).toHaveLength(2);
    expect(screen.getByText("Supplementary data")).toBeInTheDocument();
  });

  it("only offers Set as default for non-first PDFs", () => {
    setup();

    expect(screen.queryAllByTitle("Set as default PDF for left panel")).toHaveLength(
      0,
    );
    expect(screen.getAllByTitle("Move up")[0]).toBeDisabled();
    const downButtons = screen.getAllByTitle("Move down");
    expect(downButtons[downButtons.length - 1]).toBeDisabled();
  });

  it("emits reorder callbacks with the row index and direction", () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Move down")[0]);
    fireEvent.click(screen.getAllByTitle("Move up")[2]);

    expect(props.onMove).toHaveBeenNthCalledWith(1, 0, 1);
    expect(props.onMove).toHaveBeenNthCalledWith(2, 2, -1);
  });

  it("selects, shows and opens files", () => {
    const props = setup();

    fireEvent.click(screen.getByText("Main PDF"));
    fireEvent.click(screen.getAllByTitle("Show in folder")[0]);
    fireEvent.click(screen.getAllByTitle("Open in new tab")[0]);

    expect(props.onSelect).toHaveBeenCalledWith("paper.pdf");
    expect(props.onShowFile).toHaveBeenCalledWith("paper.pdf");
    expect(props.onOpen).toHaveBeenCalledWith("paper.pdf");
    expect(props.onSetDefault).not.toHaveBeenCalled();
  });

  it("saves an edited display name and description", async () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Rename")[0]);
    fireEvent.change(screen.getByDisplayValue("Main PDF"), {
      target: { value: "Renamed PDF" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("Brief description of this file..."),
      { target: { value: "Some notes" } },
    );
    fireEvent.click(screen.getByText("Save"));

    expect(props.onSaveMeta).toHaveBeenCalledWith("paper.pdf", {
      display_name: "Renamed PDF",
      description: "Some notes",
    });
    await act(async () => {});
    expect(
      screen.queryByPlaceholderText("Brief description of this file..."),
    ).toBeNull();
  });

  it("falls back to the original name when the display name is blank", async () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Rename")[0]);
    fireEvent.change(screen.getByDisplayValue("Main PDF"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByText("Save"));
    await act(async () => {});

    expect(props.onSaveMeta).toHaveBeenCalledWith("paper.pdf", {
      display_name: "paper.pdf",
      description: undefined,
    });
  });

  it("cancels an edit without saving", () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Rename")[0]);
    fireEvent.change(screen.getByDisplayValue("Main PDF"), {
      target: { value: "Changed" },
    });
    fireEvent.click(screen.getByText("Cancel"));

    expect(props.onSaveMeta).not.toHaveBeenCalled();
    expect(screen.getByText("Main PDF")).toBeInTheDocument();
  });

  it("deletes only after confirmation", async () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Delete file")[0]);
    expect(props.onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Confirm"));
    await act(async () => {});

    expect(props.onDelete).toHaveBeenCalledWith("paper.pdf");
    expect(screen.queryByText("Confirm")).toBeNull();
  });

  it("keeps the confirmation when the delete fails", async () => {
    const onDelete = vi.fn().mockRejectedValue(new Error("boom"));
    setup({ onDelete });

    fireEvent.click(screen.getAllByTitle("Delete file")[0]);
    fireEvent.click(screen.getByText("Confirm"));
    await act(async () => {});

    expect(onDelete).toHaveBeenCalledWith("paper.pdf");
    expect(screen.getByText("Confirm")).toBeInTheDocument();
  });

  it("cancels a pending delete", () => {
    const props = setup();

    fireEvent.click(screen.getAllByTitle("Delete file")[0]);
    fireEvent.click(screen.getByText("Cancel"));

    expect(props.onDelete).not.toHaveBeenCalled();
    expect(screen.queryByText("Confirm")).toBeNull();
  });
});
