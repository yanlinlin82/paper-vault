/**
 * Sidebar Guard - Prevents PDF.js from automatically opening the sidebar
 * when loading PDFs that have PageMode metadata forcing it open or when a
 * stored per-document viewer state has a sidebar view.
 *
 * Sets the pdf.js `sidebarViewOnLoad` option to `SidebarView.NONE` (0)
 * before the initial view is applied, and re-applies it once the viewer
 * preferences have resolved (preferences can overwrite the early setting).
 * Does not close a running sidebar or schedule timers, so manual toolbar
 * toggling keeps working normally.
 */

export const SIDEBAR_VIEW_ON_LOAD_OPTION = "sidebarViewOnLoad";
export const SIDEBAR_VIEW_NONE = 0;

export interface SidebarGuardViewerOptions {
  set?: (name: string, value: unknown) => void;
}

export interface SidebarGuardSidebar {
  isOpen?: boolean;
  close?: () => void;
  toggle?: (...args: unknown[]) => void;
  switchView?: (...args: unknown[]) => void;
  [key: string]: unknown;
}

export interface SidebarGuardViewerApplication {
  initializedPromise?: PromiseLike<unknown>;
  pdfSidebar?: SidebarGuardSidebar;
}

export interface SidebarGuardHost {
  PDFViewerApplicationOptions?: SidebarGuardViewerOptions;
  PDFViewerApplication?: SidebarGuardViewerApplication;
}

function defaultHost(): SidebarGuardHost {
  return window as unknown as SidebarGuardHost;
}

export function applySidebarViewOnLoadNone(host: SidebarGuardHost = defaultHost()): boolean {
  const options = host?.PDFViewerApplicationOptions;
  if (!options || typeof options.set !== "function") {
    return false;
  }
  options.set(SIDEBAR_VIEW_ON_LOAD_OPTION, SIDEBAR_VIEW_NONE);
  return true;
}

export function installSidebarGuard(host: SidebarGuardHost = defaultHost()): void {
  applySidebarViewOnLoadNone(host);

  const initializedPromise = host?.PDFViewerApplication?.initializedPromise;
  if (
    initializedPromise &&
    typeof (initializedPromise as PromiseLike<unknown>).then === "function"
  ) {
    const reapply = (): void => {
      applySidebarViewOnLoadNone(host);
    };
    (initializedPromise as PromiseLike<unknown>).then(reapply, reapply);
  }
}
