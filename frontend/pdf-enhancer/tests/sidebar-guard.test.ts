/**
 * Tests for the pdf.js sidebar guard.
 *
 * The guard sets pdf.js's `sidebarViewOnLoad` option to NONE (0) before the
 * viewer applies its initial view, then re-applies it after viewer
 * preferences resolve. This makes pdf.js ignore both the PDF Catalog
 * PageMode and per-document stored sidebar state without touching a running
 * sidebar or scheduling timers.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_VIEW_NONE,
  SIDEBAR_VIEW_ON_LOAD_OPTION,
  applySidebarViewOnLoadNone,
  installSidebarGuard,
  type SidebarGuardHost,
} from "../src/sidebar-guard";

function makeHost(initialSidebarView = -1) {
  const state = { sidebarViewOnLoad: initialSidebarView };
  const options = {
    set: vi.fn((name: string, value: unknown) => {
      if (name === SIDEBAR_VIEW_ON_LOAD_OPTION) {
        state.sidebarViewOnLoad = value as number;
      }
    }),
  };
  return { state, options };
}

describe("sidebar guard", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sets sidebarViewOnLoad to NONE when the viewer options are available", () => {
    const { state, options } = makeHost(-1);
    const host: SidebarGuardHost = { PDFViewerApplicationOptions: options };

    installSidebarGuard(host);

    expect(options.set).toHaveBeenCalledWith(SIDEBAR_VIEW_ON_LOAD_OPTION, SIDEBAR_VIEW_NONE);
    expect(state.sidebarViewOnLoad).toBe(SIDEBAR_VIEW_NONE);
  });

  it("re-applies sidebarViewOnLoad NONE after viewer preferences resolve", async () => {
    const { state, options } = makeHost(-1);
    let resolveInitialized!: () => void;
    const initializedPromise = new Promise<void>((resolve) => {
      resolveInitialized = resolve;
    });
    const host: SidebarGuardHost = {
      PDFViewerApplicationOptions: options,
      PDFViewerApplication: { initializedPromise },
    };

    installSidebarGuard(host);
    expect(state.sidebarViewOnLoad).toBe(SIDEBAR_VIEW_NONE);

    // Simulate viewer preferences overwriting the early setting.
    options.set(SIDEBAR_VIEW_ON_LOAD_OPTION, -1);
    state.sidebarViewOnLoad = -1;
    expect(state.sidebarViewOnLoad).toBe(-1);

    resolveInitialized();
    await Promise.resolve();
    await Promise.resolve();

    expect(state.sidebarViewOnLoad).toBe(SIDEBAR_VIEW_NONE);
    expect(options.set).toHaveBeenLastCalledWith(
      SIDEBAR_VIEW_ON_LOAD_OPTION,
      SIDEBAR_VIEW_NONE,
    );
  });

  it("never closes an open sidebar or schedules a timer", () => {
    vi.useFakeTimers();
    const { options } = makeHost(-1);
    const close = vi.fn();
    const host: SidebarGuardHost = {
      PDFViewerApplicationOptions: options,
      PDFViewerApplication: {
        pdfSidebar: { isOpen: true, close },
      },
    };

    installSidebarGuard(host);
    vi.advanceTimersByTime(1000);

    expect(close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the viewer sidebar and its manual toggle untouched", () => {
    const { options } = makeHost(-1);
    const sidebar = {
      isOpen: true,
      close: vi.fn(),
      toggle: vi.fn(),
      switchView: vi.fn(),
    };
    const app = { pdfSidebar: sidebar };
    const host: SidebarGuardHost = {
      PDFViewerApplicationOptions: options,
      PDFViewerApplication: app,
    };

    installSidebarGuard(host);

    expect(host.PDFViewerApplication).toBe(app);
    expect(host.PDFViewerApplication?.pdfSidebar).toBe(sidebar);
    expect(sidebar.close).not.toHaveBeenCalled();

    sidebar.toggle();
    sidebar.switchView(1);

    expect(sidebar.toggle).toHaveBeenCalledTimes(1);
    expect(sidebar.switchView).toHaveBeenCalledWith(1);
    expect(options.set).toHaveBeenCalledWith(SIDEBAR_VIEW_ON_LOAD_OPTION, SIDEBAR_VIEW_NONE);
  });

  it("removes the unused timer-based sidebar-disabler module", () => {
    const moduleUrl = new URL("../src/sidebar-disabler.ts", import.meta.url);
    const legacyModulePath =
      moduleUrl.protocol === "file:"
        ? fileURLToPath(moduleUrl)
        : resolve(process.cwd(), "src/sidebar-disabler.ts");

    expect(existsSync(legacyModulePath)).toBe(false);
  });

  it("is a no-op when the viewer options are unavailable", () => {
    expect(() => installSidebarGuard({})).not.toThrow();
    expect(applySidebarViewOnLoadNone({})).toBe(false);
  });
});
