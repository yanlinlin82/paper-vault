import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { useInboxTranslation, TRANSLATE_CONCURRENCY } from "../useInboxTranslation";
import type { InboxEntry } from "../types";

vi.mock("../api", () => ({
  translateInboxTitle: vi.fn(),
  translateInboxAbstract: vi.fn(),
}));

import { translateInboxAbstract, translateInboxTitle } from "../api";

const mockTitle = vi.mocked(translateInboxTitle);
const mockAbstract = vi.mocked(translateInboxAbstract);

function makeEntry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  const id = overrides.id ?? 1;
  return {
    id,
    pmid: String(id),
    doi: "",
    title: "Test Title",
    journal: "Test Journal",
    pub_year: 2024,
    authors: "Doe J",
    published_date: "2024-01-15",
    abstract: "An interesting abstract.",
    keywords: "test",
    urls: "",
    source: "PubMed",
    source_seq: 1,
    matched_rule_ids: "[]",
    is_read: 0,
    added_to_library: 0,
    library_key: "",
    created_at: "2024-01-15T12:00:00Z",
    read_at: null,
    translated_title: "",
    translated_abstract: "",
    archived_at: null,
    ...overrides,
  };
}

function setup() {
  const updateEntry = vi.fn();
  const updateDetailEntry = vi.fn();
  const { result } = renderHook(() =>
    useInboxTranslation({ updateEntry, updateDetailEntry }),
  );
  return { result, updateEntry, updateDetailEntry };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("translateTitle", () => {
  it("marks the entry while in flight and stores the translation", async () => {
    let release!: (value: { translated_title: string }) => void;
    mockTitle.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const { result, updateEntry } = setup();
    const entry = makeEntry();

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.translateTitle(entry);
    });
    expect(result.current.translatingIds.has(entry.id)).toBe(true);

    await act(async () => {
      release({ translated_title: "译文" });
      await pending;
    });

    expect(updateEntry).toHaveBeenCalledWith(entry.id, {
      translated_title: "译文",
    });
    expect(result.current.translatingIds.has(entry.id)).toBe(false);
  });

  it("records the server message and clears the in-flight mark", async () => {
    mockTitle.mockRejectedValue(new Error("quota exceeded"));
    const { result, updateEntry } = setup();
    const entry = makeEntry();

    await act(async () => {
      await result.current.translateTitle(entry);
    });

    expect(updateEntry).not.toHaveBeenCalled();
    expect(result.current.translatingError[entry.id]).toBe("quota exceeded");
    expect(result.current.translatingIds.has(entry.id)).toBe(false);
  });

  it("falls back to a generic message for non-Error rejections", async () => {
    mockTitle.mockRejectedValue("nope");
    const { result } = setup();

    await act(async () => {
      await result.current.translateTitle(makeEntry());
    });

    expect(result.current.translatingError[1]).toBe("Translation failed");
  });

  it("clears the stored title before re-translating", async () => {
    mockTitle.mockResolvedValue({ translated_title: "new" });
    const { result, updateEntry } = setup();
    const entry = makeEntry({ translated_title: "old" });

    await act(async () => {
      await result.current.reTranslateTitle(entry);
    });

    expect(updateEntry).toHaveBeenNthCalledWith(1, entry.id, {
      translated_title: "",
    });
    expect(updateEntry).toHaveBeenNthCalledWith(2, entry.id, {
      translated_title: "new",
    });
  });

  it("dismissTitleError removes only that entry's error", async () => {
    mockTitle.mockRejectedValue(new Error("boom"));
    const { result } = setup();
    const entry = makeEntry({ id: 7 });

    await act(async () => {
      await result.current.translateTitle(entry);
    });
    expect(result.current.translatingError[7]).toBe("boom");

    act(() => result.current.dismissTitleError(7));

    expect(result.current.translatingError[7]).toBeUndefined();
  });
});

describe("translateAbstract", () => {
  it("skips an entry that already has a translation", async () => {
    const { result, updateEntry } = setup();
    const entry = makeEntry({ translated_abstract: "已有译文" });

    await act(async () => {
      await result.current.translateAbstract(entry);
    });

    expect(mockAbstract).not.toHaveBeenCalled();
    expect(updateEntry).not.toHaveBeenCalled();
  });

  it("patches both the list entry and the open detail entry", async () => {
    mockAbstract.mockResolvedValue({ translated_abstract: "摘要译文" });
    const { result, updateEntry, updateDetailEntry } = setup();
    const entry = makeEntry();

    await act(async () => {
      await result.current.translateAbstract(entry);
    });

    expect(updateEntry).toHaveBeenCalledWith(entry.id, {
      translated_abstract: "摘要译文",
    });
    expect(updateDetailEntry).toHaveBeenCalledWith(entry.id, {
      translated_abstract: "摘要译文",
    });
    expect(result.current.abstractTranslatingId).toBeNull();
  });

  it("surfaces the failure and clears the in-flight id", async () => {
    mockAbstract.mockRejectedValue(new Error("upstream down"));
    const { result } = setup();

    await act(async () => {
      await result.current.translateAbstract(makeEntry());
    });

    expect(result.current.abstractTranslatingError).toBe("upstream down");
    expect(result.current.abstractTranslatingId).toBeNull();
  });

  it("re-translates an entry that already has a translation", async () => {
    mockAbstract.mockResolvedValue({ translated_abstract: "新译文" });
    const { result, updateEntry, updateDetailEntry } = setup();
    const entry = makeEntry({ translated_abstract: "旧译文" });

    await act(async () => {
      await result.current.reTranslateAbstract(entry);
    });

    // The "already translated" guard must not swallow the retry.
    expect(mockAbstract).toHaveBeenCalledWith(entry.id, entry.abstract);
    expect(updateEntry).toHaveBeenCalledWith(entry.id, {
      translated_abstract: "新译文",
    });
    expect(updateDetailEntry).toHaveBeenCalledWith(entry.id, {
      translated_abstract: "新译文",
    });
  });

  it("dismissAbstractError clears the message", async () => {
    mockAbstract.mockRejectedValue(new Error("down"));
    const { result } = setup();

    await act(async () => {
      await result.current.translateAbstract(makeEntry());
    });
    expect(result.current.abstractTranslatingError).toBe("down");

    act(() => result.current.dismissAbstractError());

    expect(result.current.abstractTranslatingError).toBeNull();
  });
});

describe("translateMany", () => {
  it("skips entries that already have a title", async () => {
    mockTitle.mockResolvedValue({ translated_title: "t" });
    const { result } = setup();

    await act(async () => {
      await result.current.translateMany([
        makeEntry({ id: 1, translated_title: "done" }),
      ]);
    });

    expect(mockTitle).not.toHaveBeenCalled();
    expect(result.current.pendingTranslateIds.size).toBe(0);
  });

  it("marks every entry pending and translates in chunks of three", async () => {
    const releases: Array<() => void> = [];
    mockTitle.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ translated_title: "t" }));
        }),
    );
    const { result } = setup();
    const entries = [1, 2, 3, 4, 5].map((id) => makeEntry({ id }));

    let done!: Promise<void>;
    act(() => {
      done = result.current.translateMany(entries);
    });

    // All five go into the waiting set up front, then the first chunk is
    // removed before it starts; React batches both updates, so the rendered
    // state shows the first three translating and the rest waiting.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockTitle).toHaveBeenCalledTimes(TRANSLATE_CONCURRENCY);
    expect([...result.current.pendingTranslateIds].sort()).toEqual([4, 5]);

    await act(async () => {
      releases.splice(0).forEach((release) => release());
    });
    await act(async () => {
      releases.splice(0).forEach((release) => release());
      await done;
    });

    expect(mockTitle).toHaveBeenCalledTimes(5);
    expect(result.current.pendingTranslateIds.size).toBe(0);
  });
});
