import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import PaperDetail from "../components/PaperDetail";
import type { Paper } from "../types";
import type { DownloadResult } from "../api";

vi.mock("../api", () => ({
  fetchFileUrl: vi.fn(async () => ""),
  downloadPdf: vi.fn(),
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
  fetchNotes: vi.fn(async () => ""),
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

import { downloadPdf } from "../api";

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

const authRequired: DownloadResult = {
  status: "auth_required",
  files: [],
  message: "Sign in required",
  auth_url: {
    url: "https://example.com/auth",
    source: "publisher",
    label: "Publisher",
  },
};

const downloadOk: DownloadResult = {
  status: "ok",
  files: [],
  message: "Downloaded",
};

describe("PaperDetail popup auth flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("clears polling when the auth popup closes and retries the download", async () => {
    vi.mocked(downloadPdf)
      .mockResolvedValueOnce(authRequired)
      .mockResolvedValueOnce(downloadOk);

    const intervals: (() => void)[] = [];
    vi.spyOn(globalThis, "setInterval").mockImplementation(((
      fn: () => void,
    ) => {
      intervals.push(fn);
      return intervals.length as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    vi.spyOn(globalThis, "clearInterval").mockImplementation(
      () => undefined as unknown as void,
    );

    const popup = { closed: false, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(
      popup as unknown as Window & typeof globalThis,
    );

    render(
      <PaperDetail
        paper={makePaper()}
        view="library"
        onRefresh={vi.fn()}
        active
        initialSidebarTab="files"
      />,
    );

    fireEvent.click(screen.getByText("Fetch full text"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText("Authenticating...")).toBeInTheDocument();
    expect(intervals).toHaveLength(1);

    popup.closed = true;
    act(() => {
      intervals[0]();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadPdf).toHaveBeenCalledTimes(2);
    const button = screen.getByRole("button", {
      name: "Fetch full text",
    });
    expect(button).toBeEnabled();
    expect(screen.queryByText("Authenticating...")).not.toBeInTheDocument();
  });
});
