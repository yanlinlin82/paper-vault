import { describe, it, expect, vi } from "vitest";
import {
  clampRefreshPage,
  runManualRefresh,
  type ManualRefreshActions,
  type ManualRefreshSnapshot,
} from "../manualRefresh";
import type { Paper } from "../types";

const paper = (key: string) => ({ key }) as unknown as Paper;

function makeActions(
  overrides: Partial<ManualRefreshActions> = {},
): ManualRefreshActions {
  return {
    reloadPage: vi.fn(async () => ({
      items: [paper("a")],
      total: 1,
    })),
    reloadTrash: vi.fn(async () => [paper("t")]),
    reloadAllPapers: vi.fn(async () => [paper("a"), paper("b")]),
    reloadStats: vi.fn(async () => {}),
    refreshLabelStyles: vi.fn(async () => {}),
    refreshLabels: vi.fn(() => {}),
    refreshOpenTabs: vi.fn(async () => {}),
    paperExists: vi.fn(async () => true),
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<ManualRefreshSnapshot> = {},
): ManualRefreshSnapshot {
  return {
    view: "library",
    currentPage: 3,
    selectedKey: null,
    checkedKeys: new Set<string>(),
    ...overrides,
  };
}

describe("clampRefreshPage", () => {
  it("clamps an out-of-range page to the last valid page", () => {
    expect(clampRefreshPage(5, 25, 10)).toBe(2);
    expect(clampRefreshPage(2, 25, 10)).toBe(2);
    expect(clampRefreshPage(1, 25, 10)).toBe(1);
    expect(clampRefreshPage(0, 0, 10)).toBe(0);
    expect(clampRefreshPage(4, 0, 10)).toBe(0);
  });
});

describe("runManualRefresh", () => {
  it("reloads current page, all papers, stats, labels, label styles and open tabs", async () => {
    const actions = makeActions();
    await runManualRefresh(makeSnapshot({ currentPage: 3 }), actions);

    expect(actions.reloadPage).toHaveBeenCalledWith(3);
    expect(actions.reloadTrash).not.toHaveBeenCalled();
    expect(actions.reloadAllPapers).toHaveBeenCalledTimes(1);
    expect(actions.reloadStats).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabelStyles).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabels).toHaveBeenCalledTimes(1);
    expect(actions.refreshOpenTabs).toHaveBeenCalledTimes(1);
  });

  it("still reloads every other source when the page reload returns null", async () => {
    const actions = makeActions({
      reloadPage: vi.fn(async () => null),
      reloadAllPapers: vi.fn(async () => null),
    });
    await runManualRefresh(makeSnapshot(), actions);

    expect(actions.reloadStats).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabelStyles).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabels).toHaveBeenCalledTimes(1);
    expect(actions.refreshOpenTabs).toHaveBeenCalledTimes(1);
  });

  it("uses the trash list instead of reloadPage in trash view", async () => {
    const actions = makeActions();
    const outcome = await runManualRefresh(
      makeSnapshot({
        view: "trash",
        currentPage: 2,
        selectedKey: "t",
        checkedKeys: new Set(["t"]),
      }),
      actions,
    );

    expect(actions.reloadPage).not.toHaveBeenCalled();
    expect(actions.reloadTrash).toHaveBeenCalledTimes(1);
    expect(actions.reloadAllPapers).toHaveBeenCalledTimes(1);
    expect(actions.reloadStats).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabelStyles).toHaveBeenCalledTimes(1);
    expect(actions.refreshLabels).toHaveBeenCalledTimes(1);
    expect(actions.refreshOpenTabs).toHaveBeenCalledTimes(1);
    expect(outcome.selectedKey).toBe("t");
    expect([...outcome.checkedKeys]).toEqual(["t"]);
  });

  it("keeps selected and checked keys that still exist", async () => {
    const inputChecked = new Set(["a", "b"]);
    const actions = makeActions();
    const outcome = await runManualRefresh(
      makeSnapshot({
        selectedKey: "a",
        checkedKeys: inputChecked,
      }),
      actions,
    );

    expect(outcome.selectedKey).toBe("a");
    expect([...outcome.checkedKeys]).toEqual(["a", "b"]);
    expect(actions.paperExists).not.toHaveBeenCalled();
    expect(inputChecked).toEqual(new Set(["a", "b"]));
  });

  it("drops selected and checked keys proven missing", async () => {
    const actions = makeActions({
      reloadPage: vi.fn(async () => ({
        items: [paper("a")],
        total: 1,
      })),
      reloadAllPapers: vi.fn(async () => [paper("a"), paper("keep")]),
      paperExists: vi.fn(async (key: string) => !key.startsWith("gone")),
    });
    const inputChecked = new Set(["a", "gone-checked", "keep"]);
    const outcome = await runManualRefresh(
      makeSnapshot({
        selectedKey: "gone-selected",
        checkedKeys: inputChecked,
      }),
      actions,
    );

    expect(outcome.selectedKey).toBeNull();
    expect([...outcome.checkedKeys]).toEqual(["a", "keep"]);
    expect(actions.paperExists).toHaveBeenCalledWith("gone-selected");
    expect(actions.paperExists).toHaveBeenCalledWith("gone-checked");
    expect(actions.paperExists).not.toHaveBeenCalledWith("a");
    expect(actions.paperExists).not.toHaveBeenCalledWith("keep");
    expect(inputChecked).toEqual(
      new Set(["a", "gone-checked", "keep"]),
    );
  });

  it("keeps selection when existence cannot be confirmed", async () => {
    const actions = makeActions({
      reloadPage: vi.fn(async () => ({ items: [], total: 0 })),
      reloadAllPapers: vi.fn(async () => []),
      paperExists: vi.fn(async (key: string) => {
        if (key === "unknown-reject") throw new Error("network");
        return null;
      }),
    });
    const outcome = await runManualRefresh(
      makeSnapshot({
        selectedKey: "unknown-selected",
        checkedKeys: new Set(["unknown-null", "unknown-reject"]),
      }),
      actions,
    );

    expect(outcome.selectedKey).toBe("unknown-selected");
    expect([...outcome.checkedKeys]).toEqual([
      "unknown-null",
      "unknown-reject",
    ]);
  });

  it("prunes nothing when both list and all-papers reloads fail", async () => {
    const actions = makeActions({
      reloadPage: vi.fn(async () => null),
      reloadAllPapers: vi.fn(async () => null),
    });
    const outcome = await runManualRefresh(
      makeSnapshot({
        selectedKey: "missing",
        checkedKeys: new Set(["missing", "other"]),
      }),
      actions,
    );

    expect(outcome.selectedKey).toBe("missing");
    expect([...outcome.checkedKeys]).toEqual(["missing", "other"]);
    expect(actions.paperExists).not.toHaveBeenCalled();
  });
});
