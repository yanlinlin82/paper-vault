/**
 * PDF Enhancer - Main entry point.
 * Lightweight version: only annotation rendering, search, and selection detection.
 * No EventBus listeners, no console.error overrides, no sidebar manipulation.
 */

import { pdfCore } from "./core";
import { pdfHighlighter } from "./highlighter";

function initialize(): void {
  try {
    pdfCore.init();
    pdfHighlighter.init();

    window.pdfCore = pdfCore;
    window.pdfHighlighter = pdfHighlighter;
  } catch (error) {
    console.error("[PDF Enhancer] Failed to initialize:", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize);
} else {
  initialize();
}

export { pdfCore, pdfHighlighter };
