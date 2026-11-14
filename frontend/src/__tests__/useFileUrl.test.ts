import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchFileUrl } from "../api";
import { useFileUrl } from "../useFileUrl";

vi.mock("../api", () => ({
  fetchFileUrl: vi.fn(),
}));

const mockedFetchFileUrl = vi.mocked(fetchFileUrl);

describe("useFileUrl", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns null for an empty target without calling the API", () => {
    const { result } = renderHook(() => useFileUrl(null, null));

    expect(result.current).toBeNull();
    expect(mockedFetchFileUrl).not.toHaveBeenCalled();
  });

  it("resolves a signed URL for the current target", async () => {
    mockedFetchFileUrl.mockResolvedValue("/api/files/k/p.pdf?token=signed");

    const { result } = renderHook(() => useFileUrl("k", "p.pdf"));

    await waitFor(() => {
      expect(result.current).toBe("/api/files/k/p.pdf?token=signed");
    });
    expect(mockedFetchFileUrl).toHaveBeenCalledWith("k", "p.pdf");
  });

  it("clears the URL and ignores a stale response when the target changes", async () => {
    let resolveFirst: (value: string) => void = () => {};
    mockedFetchFileUrl.mockImplementationOnce(
      () => new Promise<string>((resolve) => (resolveFirst = resolve)),
    );
    mockedFetchFileUrl.mockResolvedValueOnce("/api/files/b/q.pdf?token=second");

    const { result, rerender } = renderHook(
      ({ filename }) => useFileUrl("k", filename),
      { initialProps: { filename: "a.pdf" } },
    );

    rerender({ filename: "b.pdf" });

    await waitFor(() => {
      expect(result.current).toBe("/api/files/b/q.pdf?token=second");
    });

    // The superseded request resolving late must not overwrite the new URL.
    resolveFirst("/api/files/a/q.pdf?token=stale");
    await Promise.resolve();

    expect(result.current).toBe("/api/files/b/q.pdf?token=second");
  });

  it("stays null when minting the URL fails", async () => {
    mockedFetchFileUrl.mockRejectedValue(new Error("HTTP 404"));

    const { result } = renderHook(() => useFileUrl("k", "missing.pdf"));

    await waitFor(() => {
      expect(mockedFetchFileUrl).toHaveBeenCalled();
    });
    expect(result.current).toBeNull();
  });
});
