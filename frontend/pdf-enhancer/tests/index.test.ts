/**
 * Tests for the enhancer entry point.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  installSidebarGuard: vi.fn(),
  hideSidebarNotification: vi.fn(),
  registerMessageHandler: vi.fn(),
  notifyParent: vi.fn(),
  applyPdfTheme: vi.fn(),
  installPdfThemeStyles: vi.fn(),
  installHistorySync: vi.fn(),
}));

vi.mock("../src/sidebar-guard", () => ({
  installSidebarGuard: mocks.installSidebarGuard,
}));

vi.mock("../src/sidebar-notification", () => ({
  hideSidebarNotification: mocks.hideSidebarNotification,
}));

vi.mock("../src/theme", () => ({
  applyPdfTheme: mocks.applyPdfTheme,
  installPdfThemeStyles: mocks.installPdfThemeStyles,
}));

vi.mock("../src/viewer-state", () => ({
  installHistorySync: mocks.installHistorySync,
}));

vi.mock("../src/core", () => ({
  pdfCore: {
    init: vi.fn(),
    registerMessageHandler: mocks.registerMessageHandler,
    notifyParent: mocks.notifyParent,
  },
}));

vi.mock("../src/highlighter", () => ({
  pdfHighlighter: { init: vi.fn() },
}));

vi.mock("../src/context-menu", () => ({
  pdfContextMenu: { init: vi.fn() },
}));

vi.mock("../src/capture", () => ({
  pdfCapture: { init: vi.fn() },
}));

describe("PDF Enhancer entry point", () => {
  const listeners: Array<{ type: string; listener: EventListenerOrEventListenerObject }> = [];
  let addEventListenerSpy: ReturnType<typeof vi.spyOn> | undefined;

  beforeEach(() => {
    const original = document.addEventListener.bind(document);
    addEventListenerSpy = vi
      .spyOn(document, "addEventListener")
      .mockImplementation((type: string, listener: any, options?: any) => {
        if (type === "DOMContentLoaded") {
          listeners.push({ type, listener });
        }
        return original(type, listener, options);
      });
  });

  afterEach(() => {
    for (const { type, listener } of listeners) {
      document.removeEventListener(type, listener);
    }
    listeners.length = 0;
    addEventListenerSpy?.mockRestore();
    vi.clearAllMocks();
  });

  it("installs the sidebar guard when the enhancer initializes", async () => {
    await import("../src/index");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded"));
    }

    expect(mocks.installSidebarGuard).toHaveBeenCalledTimes(1);
  });

  it("hides the sidebar notification dot when the enhancer initializes", async () => {
    vi.resetModules();

    await import("../src/index");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded"));
    }

    expect(mocks.hideSidebarNotification).toHaveBeenCalledTimes(1);
  });

  it("registers the PDF dark mode message handler", async () => {
    vi.resetModules();

    await import("../src/index");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded"));
    }

    const call = mocks.registerMessageHandler.mock.calls.find(
      ([type]) => type === "SET_PDF_DARK_MODE",
    );
    expect(call).toBeTruthy();

    (call![1] as (data: any) => void)({ dark: true });
    expect(mocks.applyPdfTheme).toHaveBeenCalledWith(true);
  });

  it("bridges pdf.js history writes to the parent", async () => {
    vi.resetModules();

    await import("../src/index");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded"));
    }

    expect(mocks.installHistorySync).toHaveBeenCalled();
    const report = mocks.installHistorySync.mock.calls.at(-1)![0] as (
      value: string,
    ) => void;
    report('{"files":[]}');

    expect(mocks.notifyParent).toHaveBeenCalledWith("PDF_HISTORY_CHANGED", {
      value: '{"files":[]}',
    });
  });
});
