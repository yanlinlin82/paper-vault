import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PaperDetail from "../components/PaperDetail";
import type { Paper } from "../types";

vi.mock("../api", () => ({
  fetchFileUrl: vi.fn(async () => ""),
  downloadPdf: vi.fn(async () => ({
    status: "error",
    files: [],
    message: "not available",
  })),
  saveDownloadCookies: vi.fn(async () => {}),
  reorderFiles: vi.fn(async () => {}),
  uploadFile: vi.fn(async () => ({})),
  updateFileMeta: vi.fn(async () => {}),
  deleteFile: vi.fn(async () => {}),
  fetchLabels: vi.fn(async () => []),
  createLabel: vi.fn(async () => {}),
  addPaperLabel: vi.fn(async () => {}),
  removePaperLabel: vi.fn(async () => {}),
  setStar: vi.fn(async () => {}),
  removeStar: vi.fn(async () => {}),
  fetchConfig: vi.fn(async () => ({})),
  fetchNotes: vi.fn(async () => "old note"),
  saveNotes: vi.fn(async () => {}),
  updatePaper: vi.fn(async () => ({})),
  savePdfNote: vi.fn(async () => {}),
  deletePdfNote: vi.fn(async () => {}),
  updatePdfNote: vi.fn(async () => {}),
  fetchAiData: vi.fn(async () => ({})),
  translatePaper: vi.fn(async () => ({ title: "", abstract: "" })),
  UploadConflictError: class UploadConflictError extends Error {},
}));

vi.mock("../components/PdfViewer", () => ({ default: () => null }));
vi.mock("../components/TextViewer", () => ({ TextViewer: () => null }));
vi.mock("../components/AiPanel", () => ({ default: () => null }));
vi.mock("../components/CitationPanel", () => ({ default: () => null }));

import { fetchNotes, updatePaper } from "../api";

function makePaper(overrides: Partial<Paper> = {}): Paper {
  return {
    key: "k1",
    entry_type: "article",
    title: "T",
    files: [],
    labels: [],
    raw_bib: "",
    ...overrides,
  };
}

describe("PaperDetail drafts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchNotes).mockResolvedValue("old note");
  });

  it("edit_form_keeps_the_Journal_field_label", () => {
    const { container } = render(
      <PaperDetail
        paper={makePaper({ journal: "Nature", eprint: "2401.12345" })}
        view="library"
        onRefresh={vi.fn()}
        active
      />,
    );

    const editTab = Array.from(container.querySelectorAll(".tabs-tab")).find(
      (el) => el.textContent === "Edit",
    ) as HTMLElement | undefined;
    expect(editTab).toBeDefined();
    fireEvent.click(editTab!);

    const journalLabel = screen.getByText("Journal");
    const field = journalLabel.closest(".detail-field") as HTMLElement;
    expect(field).not.toBeNull();
    expect(within(field).getByDisplayValue("Nature")).toBeInTheDocument();
  });

  it("shows a loading hint instead of the files placeholder row", () => {
    const { container } = render(
      <PaperDetail
        paper={makePaper({ files: [{ name: "(files)", size: 0 }] })}
        view="library"
        onRefresh={vi.fn()}
        active
      />,
    );

    const filesTab = Array.from(container.querySelectorAll(".tabs-tab")).find(
      (el) => el.textContent === "Files",
    ) as HTMLElement | undefined;
    expect(filesTab).toBeDefined();
    fireEvent.click(filesTab!);

    expect(screen.queryByText("(files)")).not.toBeInTheDocument();
    expect(screen.queryByText("Files (1)")).not.toBeInTheDocument();
    expect(screen.queryByText("FILE")).not.toBeInTheDocument();
    expect(screen.getByText("Loading files...")).toBeInTheDocument();
  });

  it("keeps an unsaved notes draft when the paper is refreshed with the same key", async () => {
    const onRefresh = vi.fn();
    const { rerender } = render(
      <PaperDetail
        paper={makePaper()}
        view="library"
        onRefresh={onRefresh}
        active
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(fetchNotes)).toHaveBeenCalledTimes(1);
    });

    act(() => {
      window.dispatchEvent(new Event("focus-notes"));
    });

    const textarea = await screen.findByPlaceholderText(
      "Write your notes in Markdown...",
    );
    await waitFor(() => {
      expect(textarea).toHaveValue("old note");
    });

    fireEvent.change(textarea, { target: { value: "draft" } });
    expect(textarea).toHaveValue("draft");

    rerender(
      <PaperDetail
        paper={makePaper({
          title: "Refreshed title",
          files: [{ name: "paper.pdf", size: 1234 }],
        })}
        view="library"
        onRefresh={onRefresh}
        active
      />,
    );

    expect(
      screen.getByPlaceholderText("Write your notes in Markdown..."),
    ).toHaveValue("draft");
    expect(vi.mocked(fetchNotes)).toHaveBeenCalledTimes(1);
  });
  it("saves a URL added through the URL editor", async () => {
    const { container } = render(
      <PaperDetail
        paper={makePaper({ url: "https://example.org/a" })}
        view="library"
        onRefresh={vi.fn()}
        active
      />,
    );

    const editTab = Array.from(container.querySelectorAll(".tabs-tab")).find(
      (el) => el.textContent === "Edit",
    ) as HTMLElement | undefined;
    expect(editTab).toBeDefined();
    fireEvent.click(editTab!);

    fireEvent.click(screen.getByText("+ Add URL"));
    const inputs = screen.getAllByPlaceholderText("https://...");
    fireEvent.change(inputs[1], {
      target: { value: "https://example.org/b" },
    });
    fireEvent.click(screen.getAllByText("Save")[0]);

    await waitFor(() => {
      expect(vi.mocked(updatePaper)).toHaveBeenCalledWith(
        "k1",
        expect.objectContaining({
          urls: ["https://example.org/a", "https://example.org/b"],
        }),
      );
    });
  });

});
