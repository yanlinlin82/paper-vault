/**
 * Tests for hiding the pdf.js sidebar notification green dot.
 *
 * The enhancer injects a single style rule targeting only
 * `.pdfSidebarNotification::after`, leaving the sidebar toggle button,
 * tooltip/l10n attributes and click behavior untouched.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_NOTIFICATION_STYLE_ID,
  hideSidebarNotification,
} from "../src/sidebar-notification";

describe("sidebar notification", () => {
  afterEach(() => {
    document.getElementById(SIDEBAR_NOTIFICATION_STYLE_ID)?.remove();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("injects a style rule that hides the pdf.js sidebar notification dot", () => {
    hideSidebarNotification(document);

    const style = document.getElementById(SIDEBAR_NOTIFICATION_STYLE_ID);
    expect(style).not.toBeNull();
    expect(style?.tagName).toBe("STYLE");
    expect(style?.textContent).toMatch(/\.pdfSidebarNotification::after\s*\{[^}]*display:\s*none\s*!important/);
  });

  it("does not add duplicate style elements when initialized twice", () => {
    hideSidebarNotification(document);
    hideSidebarNotification(document);

    expect(document.querySelectorAll(`#${SIDEBAR_NOTIFICATION_STYLE_ID}`).length).toBe(1);
  });

  it("keeps the sidebar toggle button, its tooltip and click behavior intact", () => {
    const button = document.createElement("button");
    button.id = "sidebarToggleButton";
    button.className = "toolbarButton pdfSidebarNotification";
    button.title = "Show sidebar";
    button.setAttribute("aria-label", "Show sidebar");
    button.setAttribute("data-l10n-id", "toggle-sidebar");
    const click = vi.fn();
    button.addEventListener("click", click);
    document.body.appendChild(button);

    hideSidebarNotification(document);

    expect(button.parentElement).toBe(document.body);
    expect(button.id).toBe("sidebarToggleButton");
    expect(button.className).toBe("toolbarButton pdfSidebarNotification");
    expect(button.title).toBe("Show sidebar");
    expect(button.getAttribute("aria-label")).toBe("Show sidebar");
    expect(button.getAttribute("data-l10n-id")).toBe("toggle-sidebar");

    button.click();
    expect(click).toHaveBeenCalledTimes(1);

    const css = document.getElementById(SIDEBAR_NOTIFICATION_STYLE_ID)?.textContent ?? "";
    expect(css).not.toContain("#sidebarToggleButton");
    expect(css).not.toMatch(/\.pdfSidebarNotification\s*\{/);
    expect(css).not.toMatch(/(^|[,{]\s*)\.pdfSidebarNotification\s*(,|\{)/);
  });

  it("keeps the enhancer bundled and copied by pdf.js preparation for dev and packaged viewers", () => {
    const scriptUrl = new URL("../../../scripts/prepare-pdfjs.sh", import.meta.url);
    const scriptPath =
      scriptUrl.protocol === "file:"
        ? fileURLToPath(scriptUrl)
        : resolve(process.cwd(), "../../scripts/prepare-pdfjs.sh");
    const script = readFileSync(scriptPath, "utf8");

    const buildMatch = script.match(/npm\s+run\s+build:pdf-enhancer/);
    const injectMatch = script.match(/pdf-enhancer\.iife\.js/);
    const packageMatch = script.match(
      /if\s+\[\s*["']?\$1["']?\s*=\s*["']--package["']\s*\]/,
    );
    const copyMatch = script.match(
      /cp\s+-R\s+["']?\$FRONTEND_VENDOR["']?\s+["']?\$BACKEND_VENDOR["']?/,
    );

    expect(buildMatch).not.toBeNull();
    expect(injectMatch).not.toBeNull();
    expect(packageMatch).not.toBeNull();
    expect(copyMatch).not.toBeNull();
    expect(buildMatch!.index!).toBeLessThan(copyMatch!.index!);
    expect(packageMatch!.index!).toBeLessThan(copyMatch!.index!);
  });
});
