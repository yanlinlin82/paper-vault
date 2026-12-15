/**
 * Tests for the enhancer entry point.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  installSidebarGuard: vi.fn(),
}));

vi.mock("../src/sidebar-guard", () => ({
  installSidebarGuard: mocks.installSidebarGuard,
}));

vi.mock("../src/core", () => ({
  pdfCore: { init: vi.fn() },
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
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("installs the sidebar guard when the enhancer initializes", async () => {
    await import("../src/index");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded"));
    }

    expect(mocks.installSidebarGuard).toHaveBeenCalledTimes(1);
  });
});
