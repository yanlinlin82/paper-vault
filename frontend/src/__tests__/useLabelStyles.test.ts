import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

vi.mock("../api", () => ({ fetchLabels: vi.fn() }));

import { fetchLabels } from "../api";
import { useLabelStyles } from "../useLabelStyles";

const mockedFetchLabels = vi.mocked(fetchLabels);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useLabelStyles", () => {
  it("refreshLabelStyles re-fetches both colour maps", async () => {
    mockedFetchLabels.mockResolvedValueOnce([
      { name: "AI", count: 1, color: "blue", text_color: "red" },
      { name: "NoColor", count: 2, color: null, text_color: null },
    ]);
    const { result } = renderHook(() => useLabelStyles());

    await waitFor(() =>
      expect(result.current.labelColors).toEqual({ AI: "blue" }),
    );
    expect(result.current.labelTextColors).toEqual({ AI: "red" });

    mockedFetchLabels.mockResolvedValueOnce([
      { name: "AI", count: 1, color: "green", text_color: "yellow" },
      { name: "New", count: 1, color: "purple", text_color: "orange" },
    ]);
    await act(async () => {
      await result.current.refreshLabelStyles();
    });

    expect(mockedFetchLabels).toHaveBeenCalledTimes(2);
    expect(result.current.labelColors).toEqual({
      AI: "green",
      New: "purple",
    });
    expect(result.current.labelTextColors).toEqual({
      AI: "yellow",
      New: "orange",
    });
  });

  it("keeps the previous colour maps when a refresh fails", async () => {
    mockedFetchLabels.mockResolvedValueOnce([
      { name: "AI", count: 1, color: "blue", text_color: "red" },
    ]);
    const { result } = renderHook(() => useLabelStyles());

    await waitFor(() =>
      expect(result.current.labelColors).toEqual({ AI: "blue" }),
    );

    mockedFetchLabels.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      await result.current.refreshLabelStyles();
    });

    expect(result.current.labelColors).toEqual({ AI: "blue" });
    expect(result.current.labelTextColors).toEqual({ AI: "red" });
  });
});
