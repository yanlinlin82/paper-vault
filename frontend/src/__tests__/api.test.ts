import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  fetchPapers,
  fetchLabels,
  createLabel,
  trashPaper,
  restorePaper,
  importPdfFile,
  locatePaper,
  fetchCitationRelations,
  refreshCitationRelations,
  startCitationRefresh,
  fetchCitationRefreshProgress,
  cancelCitationRefresh,
  fetchFileUrl,
  fetchNotes,
  saveNotes,
  fetchInboxNote,
  saveInboxNote,
  saveInboxEntryLabels,
  fetchAnnotations,
  fetchPaperPosition,
  fetchExtensionState,
  paperExists,
  fetchCalendarCounts,
} from "../api";

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Mock window.electronAPI
Object.defineProperty(window, "electronAPI", {
  value: { apiUrl: "/api", scaleFactor: 1 },
  writable: true,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchPapers", () => {
  it("calls /api/papers with no params", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ items: [], total: 0 }),
    });

    await fetchPapers();
    expect(mockFetch).toHaveBeenCalledWith("/api/papers");
  });

  it("passes query params correctly", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ items: [], total: 0 }),
    });

    await fetchPapers({
      query: "deep learning",
      year: "2024",
      limit: 10,
      offset: 0,
    });

    const url = mockFetch.mock.calls[0][0];
    expect(url).toContain("/api/papers?");
    expect(url).toContain("query=deep+learning");
    expect(url).toContain("year=2024");
    expect(url).toContain("limit=10");
    expect(url).toContain("offset=0");
  });

  it("includes label_include_sub only when true", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ items: [], total: 0 }),
    });

    await fetchPapers({ label: "AI", label_include_sub: true });
    const url1 = mockFetch.mock.calls[0][0];
    expect(url1).toContain("label_include_sub=true");

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ items: [], total: 0 }),
    });

    await fetchPapers({ label: "AI", label_include_sub: false });
    const url2 = mockFetch.mock.calls[1][0];
    expect(url2).not.toContain("label_include_sub");
  });

  it("throws on non-ok response", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    await expect(fetchPapers()).rejects.toThrow("HTTP 500");
  });
});

describe("fetchCalendarCounts", () => {
  it("fetchCalendarCounts serializes active filters", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ "2025-01-10": 2 }),
    });

    await fetchCalendarCounts({
      year: 2025,
      source: "papers",
      label: "AI,topic/nlp",
      label_include_sub: true,
      type: "article",
      preset: "starred",
      query: "deep learning",
    });

    const url = new URL(mockFetch.mock.calls[0][0], "http://localhost");
    expect(url.pathname).toBe("/api/papers/calendar");
    expect(url.searchParams.get("year")).toBe("2025");
    expect(url.searchParams.get("source")).toBe("papers");
    expect(url.searchParams.get("label")).toBe("AI,topic/nlp");
    expect(url.searchParams.get("label_include_sub")).toBe("true");
    expect(url.searchParams.get("type")).toBe("article");
    expect(url.searchParams.get("preset")).toBe("starred");
    expect(url.searchParams.get("query")).toBe("deep learning");
    expect(Array.from(url.searchParams.keys())).toEqual([
      "year",
      "source",
      "label",
      "label_include_sub",
      "type",
      "preset",
      "query",
    ]);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({}),
    });
    await fetchCalendarCounts({});
    expect(mockFetch.mock.calls[1][0]).toBe("/api/papers/calendar");
  });
});

describe("fetchLabels", () => {
  it("calls /api/labels and returns parsed data", async () => {
    const labels = [{ name: "AI", count: 5, color: "blue" }];
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(labels),
    });

    const result = await fetchLabels();
    expect(mockFetch).toHaveBeenCalledWith("/api/labels");
    expect(result).toEqual(labels);
  });
});

describe("createLabel", () => {
  it("POSTs to /api/labels with correct payload", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(),
    });

    await createLabel("AI/Deep Learning");
    expect(mockFetch).toHaveBeenCalledWith("/api/labels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "AI/Deep Learning" }),
    });
  });
});

describe("trashPaper", () => {
  it("POSTs to /api/paper/{key}/trash", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: "test-key" }),
    });

    const result = await trashPaper("test-key");
    expect(mockFetch).toHaveBeenCalledWith("/api/papers/test-key/trash", {
      method: "POST",
    });
    expect(result).toEqual({ key: "test-key" });
  });
});

describe("restorePaper", () => {
  it("POSTs to /api/paper/{key}/restore", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: "test-key" }),
    });

    const result = await restorePaper("test-key");
    expect(mockFetch).toHaveBeenCalledWith("/api/trash/test-key/restore", {
      method: "POST",
    });
    expect(result).toEqual({ key: "test-key" });
  });
});

describe("importPdfFile", () => {
  it("POSTs the file to /api/papers/import-pdf and returns the paper", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          key: "imported-key",
          title: "Imported Title",
          raw_bib: "",
          files: [],
          labels: [],
          import_source: "doi",
          import_title_matched: true,
        }),
    });

    const file = new File(["%PDF"], "paper.pdf", { type: "application/pdf" });
    const result = await importPdfFile(file);

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/papers/import-pdf");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect(result.key).toBe("imported-key");
    expect(result.import_source).toBe("doi");
  });

  it("throws the backend error message on failure", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: "Only PDF files are supported" }),
    });

    await expect(importPdfFile(new File(["x"], "a.txt"))).rejects.toThrow(
      "Only PDF files are supported",
    );
  });
});

describe("locatePaper", () => {
  it("returns the matching paper for a PMID", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({ found: true, key: "k1", paper: { key: "k1" } }),
    });

    const paper = await locatePaper({ pmid: "12345678" });
    expect(mockFetch.mock.calls[0][0]).toBe(
      "/api/citations/locate?pmid=12345678",
    );
    expect(paper).toEqual({ key: "k1" });
  });

  it("returns null when the paper is not in the library", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });

    expect(await locatePaper({ doi: "10.1/x" })).toBeNull();
  });

  it("throws on other errors", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });

    await expect(locatePaper({ pmid: "1" })).rejects.toThrow("HTTP 500");
  });
});

describe("fetchCitationRelations", () => {
  it("GETs the relations for a paper key", async () => {
    const relations = {
      key: "k1",
      node: "111",
      pmid: "111",
      doi: "",
      has_data: false,
      fetched_at: null,
      references: [],
      citations: [],
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(relations),
    });

    const result = await fetchCitationRelations("k1");
    expect(mockFetch).toHaveBeenCalledWith("/api/citations/k1");
    expect(result).toEqual(relations);
  });
});

describe("refreshCitationRelations", () => {
  it("POSTs to the refresh endpoint", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: "k1", has_data: true }),
    });

    await refreshCitationRelations("k1");
    expect(mockFetch).toHaveBeenCalledWith("/api/citations/k1/refresh", {
      method: "POST",
    });
  });

  it("throws the backend error message on failure", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: () => Promise.resolve({ error: "Network error" }),
    });

    await expect(refreshCitationRelations("k1")).rejects.toThrow(
      "Network error",
    );
  });
});

describe("startCitationRefresh", () => {
  it("POSTs to refresh-all with the force flag", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ status: "started", progress: {} }),
    });

    await startCitationRefresh(true);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/citations/refresh-all?force=true",
      { method: "POST" },
    );
  });

  it("defaults to a non-forced run", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ status: "started", progress: {} }),
    });

    await startCitationRefresh();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/citations/refresh-all?force=false",
      { method: "POST" },
    );
  });
});

describe("fetchCitationRefreshProgress", () => {
  it("GETs the progress endpoint", async () => {
    const snapshot = {
      status: "building",
      total: 4,
      current: 1,
      percent: 25,
      phase: "k1",
      error: null,
      elapsed: 2.5,
      updated: 1,
      skipped: 0,
      failed: 0,
      last_error: null,
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(snapshot),
    });

    const result = await fetchCitationRefreshProgress();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/citations/refresh-all/progress",
    );
    expect(result).toEqual(snapshot);
  });
});

describe("cancelCitationRefresh", () => {
  it("POSTs to the cancel endpoint", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ status: "cancelling" }),
    });

    await cancelCitationRefresh();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/citations/refresh-all/cancel",
      { method: "POST" },
    );
  });
});

describe("API token", () => {
  it("sends X-Paper-Vault-Token when the Electron bridge provides one", async () => {
    (window as any).electronAPI.apiToken = "secret-token";
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ items: [], total: 0 }),
    });

    try {
      await fetchPapers();
    } finally {
      delete (window as any).electronAPI.apiToken;
    }

    const init = mockFetch.mock.calls[0][1];
    expect(init).toBeDefined();
    expect(new Headers(init.headers).get("X-Paper-Vault-Token")).toBe(
      "secret-token",
    );
  });
});

describe("fetchPaperPosition", () => {
  it("sends the key and sort parameters", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: "k", position: 42 }),
    });

    await expect(fetchPaperPosition("k", "year", "asc")).resolves.toBe(42);
    expect(mockFetch.mock.calls[0][0]).toBe(
      "/api/papers/position?key=k&sort_by=year&sort_dir=asc",
    );
  });

  it("returns null when the paper is unknown", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: () => Promise.resolve({}),
    });

    await expect(fetchPaperPosition("k")).resolves.toBeNull();
  });
});

describe("fetchExtensionState", () => {
  it("reads the directory the browser extension would target", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          renderer_connected: true,
          view: "library",
          label: "AI/Transformer",
          version: "0.3.0",
        }),
    });

    await expect(fetchExtensionState()).resolves.toEqual({
      renderer_connected: true,
      view: "library",
      label: "AI/Transformer",
      version: "0.3.0",
    });
    expect(mockFetch.mock.calls[0][0]).toBe("/api/extension/state");
  });
});

describe("paperExists", () => {
  it("paperExists treats 404 as missing and other errors as inconclusive", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    await expect(paperExists("a b")).resolves.toBe(true);
    expect(mockFetch.mock.calls[0][0]).toBe("/api/papers/a%20b");

    mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(paperExists("gone")).resolves.toBe(false);

    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(paperExists("error")).resolves.toBeNull();

    mockFetch.mockRejectedValueOnce(new Error("network down"));
    await expect(paperExists("offline")).resolves.toBeNull();
  });
});

describe("fetchFileUrl", () => {
  it("mints a signed URL through the authenticated endpoint", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ token: "123.sig", expires_in: 3600 }),
    });

    await expect(fetchFileUrl("demo", "paper.pdf")).resolves.toBe(
      "/api/files/demo/paper.pdf?token=123.sig",
    );
    expect(mockFetch.mock.calls[0][0]).toBe("/api/files/demo/paper.pdf/url");
    expect(mockFetch.mock.calls[0][1]?.method).toBe("POST");
  });

  it("encodes path segments", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ token: "t" }),
    });

    await expect(fetchFileUrl("demo", "a #1.pdf")).resolves.toBe(
      "/api/files/demo/a%20%231.pdf?token=t",
    );
  });

  it("rejects when the file is missing", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: () => Promise.resolve({}),
    });

    await expect(fetchFileUrl("demo", "missing.pdf")).rejects.toThrow(/404/);
  });
});

describe("error handling", () => {
  // A non-2xx response must reject: resolving as success makes the UI clear
  // its dirty flag and can overwrite real data with an empty value.
  const fail = (status = 500) => ({
    ok: false,
    status,
    json: () => Promise.resolve({ error: "boom" }),
  });

  it("fetchNotes surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(fetchNotes("k")).rejects.toThrow("boom");
  });

  it("saveNotes surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(saveNotes("k", "text")).rejects.toThrow("boom");
  });

  it("fetchInboxNote surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(fetchInboxNote("k")).rejects.toThrow("boom");
  });

  it("saveInboxNote surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(saveInboxNote("k", "text")).rejects.toThrow("boom");
  });

  it("saveInboxEntryLabels surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(saveInboxEntryLabels(1, ["a"])).rejects.toThrow("boom");
  });

  it("fetchAnnotations surfaces the server error message", async () => {
    mockFetch.mockResolvedValueOnce(fail());
    await expect(fetchAnnotations("k", "f.pdf")).rejects.toThrow("boom");
  });

  it("falls back to the status when the error body is not JSON", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: () => Promise.reject(new Error("not json")),
    });
    await expect(fetchAnnotations("k", "f.pdf")).rejects.toThrow(/502/);
  });
});
