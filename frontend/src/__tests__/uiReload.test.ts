import { describe, it, expect, vi } from "vitest";
import {
  refreshOpenPaperTabs,
  runUiReload,
  selectionToPreserve,
} from "../uiReload";
import type { UiReloadActions } from "../uiReload";
import type { Paper } from "../types";

function makeActions(): UiReloadActions {
  return {
    reloadPage: vi.fn(async () => undefined),
    reloadTrash: vi.fn(async () => undefined),
    reloadStats: vi.fn(async () => undefined),
    reloadInbox: vi.fn(async () => undefined),
    reloadInboxRules: vi.fn(async () => undefined),
    reloadInboxEntries: vi.fn(async () => undefined),
    refreshLabels: vi.fn(async () => undefined),
    refreshLabelStyles: vi.fn(async () => undefined),
    refreshOpenTabs: vi.fn(async () => undefined),
    reloadAllPapers: vi.fn(async () => undefined),
  };
}

function paper(key: string): Paper {
  return {
    key,
    entry_type: "article",
    raw_bib: "",
    files: [],
    labels: [],
  };
}

describe("runUiReload", () => {
  it("reloads the current page, labels, label styles and open tabs for library writes", async () => {
    const actions = makeActions();

    await runUiReload("library", 3, actions);

    expect(actions.reloadPage).toHaveBeenCalledWith(3);
    expect(actions.reloadStats).toHaveBeenCalledOnce();
    expect(actions.refreshLabels).toHaveBeenCalledOnce();
    expect(actions.refreshLabelStyles).toHaveBeenCalledOnce();
    expect(actions.refreshOpenTabs).toHaveBeenCalledOnce();
    expect(actions.reloadAllPapers).toHaveBeenCalledOnce();
    expect(actions.reloadTrash).not.toHaveBeenCalled();
    expect(actions.reloadInbox).not.toHaveBeenCalled();
    expect(actions.reloadInboxRules).not.toHaveBeenCalled();
    expect(actions.reloadInboxEntries).not.toHaveBeenCalled();
  });

  it("refreshes allPapers alongside the library reload", async () => {
    const actions = makeActions();

    await runUiReload("library", 3, actions);
    expect(actions.reloadAllPapers).toHaveBeenCalledOnce();
    expect(actions.reloadPage).toHaveBeenCalledWith(3);

    const statsActions = makeActions();
    await runUiReload("stats", 3, statsActions);
    expect(statsActions.reloadAllPapers).not.toHaveBeenCalled();
  });

  it("reloads trash, labels, label styles and open tabs for trash writes", async () => {
    const actions = makeActions();

    await runUiReload("trash", 2, actions);

    expect(actions.reloadTrash).toHaveBeenCalledOnce();
    expect(actions.reloadStats).toHaveBeenCalledOnce();
    expect(actions.refreshLabels).toHaveBeenCalledOnce();
    expect(actions.refreshLabelStyles).toHaveBeenCalledOnce();
    expect(actions.refreshOpenTabs).toHaveBeenCalledOnce();
    expect(actions.reloadAllPapers).toHaveBeenCalledOnce();
    expect(actions.reloadPage).not.toHaveBeenCalled();
    expect(actions.reloadInbox).not.toHaveBeenCalled();
  });

  it("reloads inbox stats, rules and entries for inbox writes", async () => {
    const actions = makeActions();

    await runUiReload("inbox", 4, actions);

    expect(actions.reloadInbox).toHaveBeenCalledOnce();
    expect(actions.reloadInboxRules).toHaveBeenCalledOnce();
    expect(actions.reloadInboxEntries).toHaveBeenCalledOnce();
    expect(actions.reloadPage).not.toHaveBeenCalled();
    expect(actions.reloadTrash).not.toHaveBeenCalled();
    expect(actions.reloadStats).not.toHaveBeenCalled();
    expect(actions.refreshLabels).not.toHaveBeenCalled();
    expect(actions.refreshLabelStyles).not.toHaveBeenCalled();
    expect(actions.refreshOpenTabs).not.toHaveBeenCalled();
    expect(actions.reloadAllPapers).not.toHaveBeenCalled();
  });

  it("keeps every source isolated when one reload callback fails", async () => {
    const rejecting = makeActions();
    rejecting.reloadPage = vi.fn(async () => {
      throw new Error("network down");
    });

    await expect(runUiReload("library", 3, rejecting)).resolves.toBeUndefined();
    expect(rejecting.reloadPage).toHaveBeenCalledWith(3);
    expect(rejecting.reloadStats).toHaveBeenCalledOnce();
    expect(rejecting.refreshLabels).toHaveBeenCalledOnce();
    expect(rejecting.refreshLabelStyles).toHaveBeenCalledOnce();
    expect(rejecting.refreshOpenTabs).toHaveBeenCalledOnce();
    expect(rejecting.reloadAllPapers).toHaveBeenCalledOnce();

    const throwing = makeActions();
    throwing.reloadStats = vi.fn(() => {
      throw new Error("boom synchronously");
    });

    await expect(runUiReload("library", 3, throwing)).resolves.toBeUndefined();
    expect(throwing.reloadPage).toHaveBeenCalledWith(3);
    expect(throwing.reloadStats).toHaveBeenCalledOnce();
    expect(throwing.refreshLabels).toHaveBeenCalledOnce();
    expect(throwing.refreshLabelStyles).toHaveBeenCalledOnce();
    expect(throwing.refreshOpenTabs).toHaveBeenCalledOnce();
    expect(throwing.reloadAllPapers).toHaveBeenCalledOnce();
  });
});

describe("refreshOpenPaperTabs", () => {
  it("closes open tabs only when the paper is confirmed missing", async () => {
    const refreshTab = vi.fn(async (key: string) => {
      if (key === "missing") return null;
      if (key === "error") return undefined;
      return paper(key);
    });
    const closeTab = vi.fn();

    await refreshOpenPaperTabs(
      ["present", "missing", "error"],
      refreshTab,
      closeTab,
    );

    expect(refreshTab).toHaveBeenCalledTimes(3);
    expect(refreshTab).toHaveBeenNthCalledWith(1, "present");
    expect(refreshTab).toHaveBeenNthCalledWith(2, "missing");
    expect(refreshTab).toHaveBeenNthCalledWith(3, "error");
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(closeTab).toHaveBeenCalledWith("missing");
  });
});

describe("selectionToPreserve", () => {
  it("preserves a selection that moved off the reloaded page", () => {
    const refreshed = [paper("a"), paper("b")];

    const result = selectionToPreserve("moved", refreshed);

    expect(result).toEqual({ key: "moved", papers: refreshed });
    expect(result?.papers).toBe(refreshed);
  });

  it("does not preserve a selection that is still on the reloaded page", () => {
    expect(selectionToPreserve("a", [paper("a"), paper("b")])).toBeNull();
  });

  it("does not preserve when there is no selection or the reload failed", () => {
    expect(selectionToPreserve(null, [paper("a")])).toBeNull();
    expect(selectionToPreserve("moved", null)).toBeNull();
  });
});
