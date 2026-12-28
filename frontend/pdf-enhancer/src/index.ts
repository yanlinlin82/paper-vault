/**
 * PDF Enhancer - Main entry point.
 * Lightweight version: only annotation rendering, search, and selection detection.
 * No EventBus listeners, no console.error overrides. The sidebar is prevented
 * from auto-opening only via pdf.js's initial option; the running sidebar is
 * never manipulated. The sidebar notification dot is hidden via injected CSS.
 */

import { hideSidebarNotification } from "./sidebar-notification";
import { installSidebarGuard } from "./sidebar-guard";
import { applyPdfTheme, installPdfThemeStyles } from "./theme";
import { installHistorySync } from "./viewer-state";
import { pdfCore } from "./core";
import { pdfHighlighter } from "./highlighter";
import { pdfContextMenu } from "./context-menu";
import { pdfCapture } from "./capture";

function initialize(): void {
  try {
    hideSidebarNotification();
    installSidebarGuard();
    installPdfThemeStyles();
    pdfCore.init();
    installHistorySync((value) =>
      pdfCore.notifyParent("PDF_HISTORY_CHANGED", { value }),
    );
    pdfCore.registerMessageHandler("SET_PDF_DARK_MODE", (data) => {
      applyPdfTheme(Boolean(data?.dark));
    });
    pdfHighlighter.init();
    pdfContextMenu.init();
    pdfCapture.init();

    window.pdfCore = pdfCore;
    window.pdfHighlighter = pdfHighlighter;
    window.pdfContextMenu = pdfContextMenu;
    window.pdfCapture = pdfCapture;
  } catch (error) {
    console.error("[PDF Enhancer] Failed to initialize:", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize);
} else {
  initialize();
}

export { pdfCore, pdfHighlighter, pdfContextMenu, pdfCapture };
