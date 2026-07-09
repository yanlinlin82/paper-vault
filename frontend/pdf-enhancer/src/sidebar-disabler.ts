/**
 * Sidebar Disabler - Prevents PDF.js from automatically opening the sidebar
 * when loading PDFs that have PageMode metadata forcing it open.
 *
 * Uses a simple approach: close the sidebar after the PDF is ready,
 * instead of intercepting internal pdf.js properties.
 */

declare global {
  interface Window {
    pdfSidebarDisabler?: PDFSidebarDisabler;
  }
}

export class PDFSidebarDisabler {
  private initialized: boolean = false;

  init(): void {
    if (this.initialized) return;
    this.waitForSidebar();
    this.initialized = true;
  }

  private waitForSidebar(): void {
    let attempts = 0;
    const maxAttempts = 50;

    const check = (): void => {
      attempts++;
      const app = (window as any).PDFViewerApplication;
      if (app?.pdfSidebar) {
        // Close sidebar after a short delay to let pdf.js finish any
        // auto-open triggered by PageMode metadata.
        setTimeout(() => {
          if (app.pdfSidebar?.isOpen) {
            app.pdfSidebar.close();
          }
        }, 100);
      } else if (attempts < maxAttempts) {
        setTimeout(check, 100);
      }
    };
    check();
  }
}

export const pdfSidebarDisabler = new PDFSidebarDisabler();
