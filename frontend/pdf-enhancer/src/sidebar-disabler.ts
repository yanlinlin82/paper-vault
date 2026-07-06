/**
 * Sidebar Disabler - Prevents PDF.js from automatically opening the sidebar
 * when loading PDFs that have PageMode metadata forcing it open.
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
    this.interceptPageMode();
    this.initialized = true;
  }

  private interceptPageMode(): void {
    const checkApp = (): void => {
      const app = (window as any).PDFViewerApplication;
      if (!app) {
        setTimeout(checkApp, 50);
        return;
      }

      let doc: any = null;
      Object.defineProperty(app, "pdfDocument", {
        get() {
          return doc;
        },
        set(newDoc: any) {
          if (newDoc && newDoc.getPageMode) {
            const origGetPageMode = newDoc.getPageMode.bind(newDoc);
            newDoc.getPageMode = () => {
              return Promise.resolve("UseNone");
            };
          }
          doc = newDoc;
        },
        configurable: true,
      });
    };
    checkApp();
  }
}

export const pdfSidebarDisabler = new PDFSidebarDisabler();
