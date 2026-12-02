import { describe, it, expect, vi } from "vitest";
import { dispatchUiCommand, readFilters } from "../uiCommands";
import type { UiCommandActions } from "../uiCommands";
import type { UiCommand } from "../types";

function makeActions(): UiCommandActions {
  return {
    navigate: vi.fn(),
    openPaper: vi.fn(),
    activateTab: vi.fn(),
    closeTabs: vi.fn(),
    setFilter: vi.fn(),
    setSelection: vi.fn(),
    setPreview: vi.fn(),
    setTheme: vi.fn(),
    showDialog: vi.fn(),
    toast: vi.fn(),
    reload: vi.fn(),
    capture: vi.fn(async () => ({ mime: "image/png" })),
    focusWindow: vi.fn(async () => true),
  };
}

function command(
  type: string,
  args: Record<string, unknown> = {},
): UiCommand {
  return { id: "cmd", type, args };
}

describe("dispatchUiCommand", () => {
  it("navigates with typed filters and a selected key", async () => {
    const actions = makeActions();
    const result = await dispatchUiCommand(
      command("navigate", {
        view: "trash",
        filters: {
          labels: ["topic/a"],
          year: "2024",
          sort_dir: "asc",
          label_include_sub: false,
          ignored: 42,
        },
        selected_key: "k1",
      }),
      actions,
    );

    expect(actions.navigate).toHaveBeenCalledWith(
      "trash",
      {
        labels: ["topic/a"],
        year: "2024",
        sort_dir: "asc",
        label_include_sub: false,
      },
      "k1",
    );
    expect(result).toEqual({ view: "trash" });
  });

  it("opens a paper with an optional sidebar tab", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("open_paper", { key: "k1", sidebar_tab: "notes" }),
      actions,
    );
    expect(actions.openPaper).toHaveBeenCalledWith("k1", "notes");
  });

  it("rejects open_paper without a key", async () => {
    const actions = makeActions();
    await expect(
      dispatchUiCommand(command("open_paper", {}), actions),
    ).rejects.toThrow("key is required");
    expect(actions.openPaper).not.toHaveBeenCalled();
  });

  it("activates a tab, defaulting to the library", async () => {
    const actions = makeActions();
    await dispatchUiCommand(command("activate_tab", {}), actions);
    expect(actions.activateTab).toHaveBeenCalledWith("library");
  });

  it("dispatches every close mode", async () => {
    const actions = makeActions();
    for (const mode of ["one", "others", "right", "all"]) {
      await dispatchUiCommand(command("close_tabs", { mode, key: "k1" }), actions);
    }
    expect(actions.closeTabs).toHaveBeenNthCalledWith(1, "one", "k1");
    expect(actions.closeTabs).toHaveBeenNthCalledWith(2, "others", "k1");
    expect(actions.closeTabs).toHaveBeenNthCalledWith(3, "right", "k1");
    expect(actions.closeTabs).toHaveBeenNthCalledWith(4, "all", "k1");
  });

  it("rejects an unknown close mode", async () => {
    const actions = makeActions();
    await expect(
      dispatchUiCommand(command("close_tabs", { mode: "sideways" }), actions),
    ).rejects.toThrow("Unknown close mode");
  });

  it("passes set_filter fields through", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("set_filter", { labels: ["a"], query: "crispr" }),
      actions,
    );
    expect(actions.setFilter).toHaveBeenCalledWith({
      labels: ["a"],
      query: "crispr",
    });
  });

  it("selects keys", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("set_selection", { keys: ["a", "b"] }),
      actions,
    );
    expect(actions.setSelection).toHaveBeenCalledWith(["a", "b"]);
  });

  it("sets the preview panel", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("set_preview", { visible: false, position: "bottom" }),
      actions,
    );
    expect(actions.setPreview).toHaveBeenCalledWith(false, "bottom");
  });

  it("sets the theme and rejects unknown themes", async () => {
    const actions = makeActions();
    await dispatchUiCommand(command("set_theme", { theme: "dark" }), actions);
    expect(actions.setTheme).toHaveBeenCalledWith("dark");

    await expect(
      dispatchUiCommand(command("set_theme", { theme: "sepia" }), actions),
    ).rejects.toThrow("Unknown theme");
  });

  it("opens known dialogs and rejects unknown ones", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("show_dialog", { name: "about", args: { tab: "credits" } }),
      actions,
    );
    expect(actions.showDialog).toHaveBeenCalledWith("about", {
      tab: "credits",
    });

    await expect(
      dispatchUiCommand(command("show_dialog", { name: "rm-rf" }), actions),
    ).rejects.toThrow("Unknown dialog");
  });

  it("validates toast levels", async () => {
    const actions = makeActions();
    await dispatchUiCommand(
      command("toast", { message: "hi", level: "warning" }),
      actions,
    );
    expect(actions.toast).toHaveBeenCalledWith("hi", "warning");

    await expect(
      dispatchUiCommand(
        command("toast", { message: "hi", level: "shout" }),
        actions,
      ),
    ).rejects.toThrow("Unknown toast level");
  });

  it("validates reload scopes", async () => {
    const actions = makeActions();
    await dispatchUiCommand(command("reload", { scope: "inbox" }), actions);
    expect(actions.reload).toHaveBeenCalledWith("inbox");

    await expect(
      dispatchUiCommand(command("reload", { scope: "everything" }), actions),
    ).rejects.toThrow("Unknown reload scope");
  });

  it("awaits capture and focus_window", async () => {
    const actions = makeActions();
    const result = await dispatchUiCommand(command("capture"), actions);
    expect(actions.capture).toHaveBeenCalledOnce();
    expect(result).toEqual({ mime: "image/png" });

    await dispatchUiCommand(command("focus_window"), actions);
    expect(actions.focusWindow).toHaveBeenCalledOnce();
  });

  it("rejects unknown command types", async () => {
    const actions = makeActions();
    await expect(
      dispatchUiCommand(command("rm_rf"), actions),
    ).rejects.toThrow("Unknown UI command");
  });
});

describe("readFilters", () => {
  it("keeps only well-typed fields", () => {
    expect(
      readFilters({
        labels: ["a", 2],
        year: "2024",
        type: 7,
        sort_dir: "desc",
        label_include_sub: true,
        unknown: "x",
      }),
    ).toEqual({
      labels: ["a", "2"],
      year: "2024",
      sort_dir: "desc",
      label_include_sub: true,
    });
  });

  it("returns an empty object for non-objects", () => {
    expect(readFilters(undefined)).toEqual({});
    expect(readFilters("labels=a")).toEqual({});
  });
});
