/**
 * PDF Viewer Theme - Switches pdf.js's own viewer theme (toolbar, sidebar,
 * page backdrop) and the rendered page content between light and dark,
 * independently of the Paper Vault app theme.
 *
 * pdf.js decides its chrome theme from the `viewerCssTheme` option (0 auto,
 * 1 light, 2 dark) only once during initialize, where it writes
 * `color-scheme` as an inline style on the root element; viewer.css colours
 * are all `light-dark()` pairs, so setting that property re-themes a running
 * viewer immediately.
 *
 * pdf.js 6 has no page-content inversion option, so dark mode adds a root
 * class and inverts the page canvas with a CSS filter. The filter sits on
 * `.canvasWrapper` (the rendered page bitmap), not on `.page`, so the
 * enhancer's highlight overlays stay unfiltered; they switch from `multiply`
 * to `screen` so they stay visible on the dark page. Captures and image
 * exports draw from the raw canvas, so they keep the original colours.
 */

export const VIEWER_CSS_THEME_OPTION = "viewerCssTheme";
export const VIEWER_CSS_THEME_LIGHT = 1;
export const VIEWER_CSS_THEME_DARK = 2;

export const PDF_DARK_MODE_CLASS = "pv-pdf-dark";
export const PDF_THEME_STYLE_ID = "pv-pdf-theme-style";

export const PDF_THEME_CSS = `
html.${PDF_DARK_MODE_CLASS} .pdfViewer .page {
  background-color: #1b1b1b;
}
html.${PDF_DARK_MODE_CLASS} .canvasWrapper {
  filter: invert(0.92) hue-rotate(180deg);
}
html.${PDF_DARK_MODE_CLASS} .pv-highlight-overlay {
  mix-blend-mode: screen;
}
`;

export interface PdfThemeViewerOptions {
  set?: (name: string, value: unknown) => void;
}

export interface PdfThemeDocumentElement {
  style?: {
    setProperty?: (name: string, value: string) => void;
  };
  classList?: {
    toggle?: (token: string, force?: boolean) => boolean;
  };
}

export interface PdfThemeDocument {
  documentElement?: PdfThemeDocumentElement;
}

export interface PdfThemeHost {
  PDFViewerApplicationOptions?: PdfThemeViewerOptions;
  document?: PdfThemeDocument;
}

function defaultHost(): PdfThemeHost {
  return window as unknown as PdfThemeHost;
}

export function installPdfThemeStyles(doc: Document = document): void {
  if (doc.getElementById(PDF_THEME_STYLE_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = PDF_THEME_STYLE_ID;
  style.textContent = PDF_THEME_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}

export function applyPdfTheme(
  dark: boolean,
  host: PdfThemeHost = defaultHost(),
): boolean {
  const root = host.document?.documentElement;
  const style = root?.style;
  if (!style || typeof style.setProperty !== "function") {
    return false;
  }
  host.PDFViewerApplicationOptions?.set?.(
    VIEWER_CSS_THEME_OPTION,
    dark ? VIEWER_CSS_THEME_DARK : VIEWER_CSS_THEME_LIGHT,
  );
  root.classList?.toggle?.(PDF_DARK_MODE_CLASS, dark);
  style.setProperty("color-scheme", dark ? "dark" : "light");
  return true;
}
