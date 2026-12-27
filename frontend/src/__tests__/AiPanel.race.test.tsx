import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import AiPanel from "../components/AiPanel";
import type { Paper } from "../types";

vi.mock("../api", () => ({
  fetchAiConfig: vi.fn(),
  fetchAiData: vi.fn(),
  interpretPaper: vi.fn(),
  chatAboutPaper: vi.fn(),
  saveAiChat: vi.fn(),
}));

import { fetchAiConfig, fetchAiData, saveAiChat } from "../api";

function makePaper(key: string): Paper {
  return {
    key,
    entry_type: "article",
    title: `Title ${key}`,
    raw_bib: "",
    files: [],
    labels: [],
  };
}

function chatData(content: string) {
  return {
    chat: {
      messages: [{ role: "assistant", content }],
      strict: true,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAiConfig).mockResolvedValue({
    configured: true,
    source: "config",
  });
  vi.mocked(saveAiChat).mockResolvedValue(undefined);
});

describe("AiPanel stale-response guard", () => {
  it("does not initialize paper B's chat from paper A's late response", async () => {
    let resolveA!: (value: Record<string, unknown>) => void;
    let resolveB!: (value: Record<string, unknown>) => void;
    const promiseA = new Promise<Record<string, unknown>>((resolve) => {
      resolveA = resolve;
    });
    const promiseB = new Promise<Record<string, unknown>>((resolve) => {
      resolveB = resolve;
    });
    vi.mocked(fetchAiData).mockImplementation((key: string) =>
      key === "A" ? promiseA : promiseB,
    );

    const { rerender } = render(<AiPanel paper={makePaper("A")} />);
    await screen.findByText("AI 论文解读");
    await waitFor(() => expect(fetchAiData).toHaveBeenCalledWith("A"));

    rerender(<AiPanel paper={makePaper("B")} />);
    await waitFor(() => expect(fetchAiData).toHaveBeenCalledWith("B"));

    // Paper A's slower response arrives while paper B is displayed.
    await act(async () => {
      resolveA(chatData("stale answer from A"));
    });
    expect(screen.queryByText("stale answer from A")).not.toBeInTheDocument();

    await act(async () => {
      resolveB(chatData("fresh answer from B"));
    });
    expect(await screen.findByText("fresh answer from B")).toBeInTheDocument();
    expect(screen.queryByText("stale answer from A")).not.toBeInTheDocument();
  });
});
