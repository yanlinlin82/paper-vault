import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api", () => ({
  reportUiState: vi.fn(async () => {}),
  pollUiCommand: vi.fn(),
  completeUiCommand: vi.fn(async () => {}),
}));

import { completeUiCommand, pollUiCommand, reportUiState } from "../api";
import { useUiCommandChannel } from "../useUiCommandChannel";
import type { UiCommand, UiSnapshot } from "../types";

const snapshot: UiSnapshot = {
  view: "library",
  filters: {},
  sort: {},
  selected_key: null,
  checked_keys: [],
  open_tabs: [],
  active_tab: "library",
  preview: {},
  theme: "system",
  dialogs: [],
  counts: {},
};

const pending = () => new Promise<UiCommand | null>(() => {});

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.mocked(pollUiCommand).mockReturnValue(pending());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useUiCommandChannel", () => {
  it("debounces the initial snapshot report", async () => {
    const dispatch = vi.fn(async () => ({}));
    renderHook(() => useUiCommandChannel({ snapshot, dispatch }));

    await act(async () => {
      vi.advanceTimersByTime(249);
    });
    expect(reportUiState).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(reportUiState).toHaveBeenCalledTimes(1);
  });

  it("sends a heartbeat every 10 seconds", async () => {
    const dispatch = vi.fn(async () => ({}));
    renderHook(() => useUiCommandChannel({ snapshot, dispatch }));

    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(reportUiState).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(reportUiState).toHaveBeenCalledTimes(2);
  });

  it("dispatches a command and acknowledges the result", async () => {
    const command: UiCommand = {
      id: "c1",
      type: "toast",
      args: { message: "hi" },
    };
    vi.mocked(pollUiCommand)
      .mockResolvedValueOnce(command)
      .mockReturnValue(pending());
    const dispatch = vi.fn(async () => ({ ok: true }));

    renderHook(() => useUiCommandChannel({ snapshot, dispatch }));
    await act(async () => {
      await flush();
    });

    expect(dispatch).toHaveBeenCalledWith(command);
    expect(completeUiCommand).toHaveBeenCalledWith("c1", {
      ok: true,
      result: { ok: true },
    });
  });

  it("acknowledges duplicate deliveries without re-dispatching", async () => {
    const command: UiCommand = {
      id: "c1",
      type: "toast",
      args: { message: "hi" },
    };
    vi.mocked(pollUiCommand)
      .mockResolvedValueOnce(command)
      .mockResolvedValueOnce(command)
      .mockReturnValue(pending());
    const dispatch = vi.fn(async () => ({}));

    renderHook(() => useUiCommandChannel({ snapshot, dispatch }));
    await act(async () => {
      await flush();
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(completeUiCommand).toHaveBeenCalledTimes(2);
    expect(vi.mocked(completeUiCommand).mock.calls[1]).toEqual([
      "c1",
      { ok: true, result: {} },
    ]);
  });

  it("reports a dispatch error", async () => {
    const command: UiCommand = {
      id: "c1",
      type: "toast",
      args: { message: "hi" },
    };
    vi.mocked(pollUiCommand)
      .mockResolvedValueOnce(command)
      .mockReturnValue(pending());
    const dispatch = vi.fn(async () => {
      throw new Error("boom");
    });

    renderHook(() => useUiCommandChannel({ snapshot, dispatch }));
    await act(async () => {
      await flush();
    });

    expect(completeUiCommand).toHaveBeenCalledWith("c1", {
      ok: false,
      error: { message: "Error: boom" },
    });
  });

  it("does not dispatch a command that resolves after unmount", async () => {
    let resolvePoll: (value: UiCommand | null) => void = () => {};
    const poll = new Promise<UiCommand | null>((resolve) => {
      resolvePoll = resolve;
    });
    vi.mocked(pollUiCommand).mockReturnValue(poll);
    const dispatch = vi.fn(async () => ({}));

    const { unmount } = renderHook(() =>
      useUiCommandChannel({ snapshot, dispatch }),
    );
    unmount();
    resolvePoll({ id: "c1", type: "toast", args: { message: "hi" } });
    await act(async () => {
      await flush();
    });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does nothing when disabled", async () => {
    const dispatch = vi.fn(async () => ({}));
    renderHook(() =>
      useUiCommandChannel({ snapshot, dispatch, enabled: false }),
    );

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    expect(reportUiState).not.toHaveBeenCalled();
    expect(pollUiCommand).not.toHaveBeenCalled();
  });
});
