/**
 * Tests for the pdf.js viewer theme switcher.
 *
 * pdf.js reads `viewerCssTheme` once during initialize, so a running viewer
 * is re-themed by setting `color-scheme` on the root element directly. Dark
 * mode also toggles the root class whose CSS inverts the page canvas.
 */

import { describe, expect, it, vi } from "vitest";
import {
  PDF_DARK_MODE_CLASS,
  PDF_THEME_CSS,
  PDF_THEME_STYLE_ID,
  VIEWER_CSS_THEME_DARK,
  VIEWER_CSS_THEME_LIGHT,
  VIEWER_CSS_THEME_OPTION,
  applyPdfTheme,
  installPdfThemeStyles,
  type PdfThemeHost,
} from "../src/theme";

function makeHost() {
  const set = vi.fn();
  const setProperty = vi.fn();
  const toggle = vi.fn();
  const host: PdfThemeHost = {
    PDFViewerApplicationOptions: { set },
    document: {
      documentElement: {
        style: { setProperty },
        classList: { toggle },
      },
    },
  };
  return { host, set, setProperty, toggle };
}

describe("applyPdfTheme", () => {
  it("switches a running viewer to dark", () => {
    const { host, set, setProperty, toggle } = makeHost();

    expect(applyPdfTheme(true, host)).toBe(true);
    expect(set).toHaveBeenCalledWith(
      VIEWER_CSS_THEME_OPTION,
      VIEWER_CSS_THEME_DARK,
    );
    expect(toggle).toHaveBeenCalledWith(PDF_DARK_MODE_CLASS, true);
    expect(setProperty).toHaveBeenCalledWith("color-scheme", "dark");
  });

  it("switches a running viewer to light", () => {
    const { host, set, setProperty, toggle } = makeHost();

    expect(applyPdfTheme(false, host)).toBe(true);
    expect(set).toHaveBeenCalledWith(
      VIEWER_CSS_THEME_OPTION,
      VIEWER_CSS_THEME_LIGHT,
    );
    expect(toggle).toHaveBeenCalledWith(PDF_DARK_MODE_CLASS, false);
    expect(setProperty).toHaveBeenCalledWith("color-scheme", "light");
  });

  it("still sets color-scheme when the viewer options are absent", () => {
    const setProperty = vi.fn();
    const host: PdfThemeHost = {
      document: { documentElement: { style: { setProperty } } },
    };

    expect(applyPdfTheme(true, host)).toBe(true);
    expect(setProperty).toHaveBeenCalledWith("color-scheme", "dark");
  });

  it("is a no-op without a document style", () => {
    expect(applyPdfTheme(true, {})).toBe(false);
  });
});

describe("installPdfThemeStyles", () => {
  it("injects the page-inversion style once", () => {
    document.head.innerHTML = "";
    installPdfThemeStyles(document);
    installPdfThemeStyles(document);

    const style = document.getElementById(PDF_THEME_STYLE_ID);
    expect(style).toBeTruthy();
    expect(document.querySelectorAll(`#${PDF_THEME_STYLE_ID}`)).toHaveLength(1);
    expect(style?.textContent).toBe(PDF_THEME_CSS);
  });

  it("inverts the page canvas and the dark page background", () => {
    expect(PDF_THEME_CSS).toContain(`html.${PDF_DARK_MODE_CLASS} .canvasWrapper`);
    expect(PDF_THEME_CSS).toContain("invert(");
    expect(PDF_THEME_CSS).toContain("hue-rotate(180deg)");
    expect(PDF_THEME_CSS).toContain(`html.${PDF_DARK_MODE_CLASS} .pdfViewer .page`);
    expect(PDF_THEME_CSS).toContain(`html.${PDF_DARK_MODE_CLASS} .pv-highlight-overlay`);
  });
});
