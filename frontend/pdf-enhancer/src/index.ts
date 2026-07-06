/**
 * PDF Enhancer - Main entry point.
 * Injected into the pdf.js iframe to provide annotation, search, and UI fixes.
 */

import { pdfCore } from "./core";
import { pdfHighlighter } from "./highlighter";
import { pdfScrollFix } from "./scroll-fix";
import { pdfSidebarDisabler } from "./sidebar-disabler";

function initialize(): void {
  try {
    pdfCore.init();
    pdfScrollFix.init();
    pdfSidebarDisabler.init();
    pdfHighlighter.init();

    // Export to window for debugging
    window.pdfCore = pdfCore;
    window.pdfHighlighter = pdfHighlighter;
    window.pdfScrollFix = pdfScrollFix;
    window.pdfSidebarDisabler = pdfSidebarDisabler;
  } catch (error) {
    console.error("[PDF Enhancer] Failed to initialize:", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize);
} else {
  initialize();
}

export { pdfCore, pdfHighlighter, pdfScrollFix, pdfSidebarDisabler };
