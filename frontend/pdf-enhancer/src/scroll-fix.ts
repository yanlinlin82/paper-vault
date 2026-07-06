/**
 * Scroll Fix Module - Suppresses "offsetParent is not set" errors
 * from PDF.js when the viewer is inside a hidden or not-yet-rendered iframe.
 */

declare global {
  interface Window {
    pdfScrollFix?: PDFScrollFix;
  }
}

export class PDFScrollFix {
  private originalConsoleError: (...args: any[]) => void;
  private isInitialized: boolean = false;

  constructor() {
    this.originalConsoleError = console.error;
  }

  init(): void {
    if (this.isInitialized) return;
    this.suppressOffsetParentErrors();
    this.isInitialized = true;
  }

  private suppressOffsetParentErrors(): void {
    console.error = (...args: any[]) => {
      const message = args.join(" ");
      if (message.includes("offsetParent is not set -- cannot scroll")) {
        return;
      }
      this.originalConsoleError.apply(console, args);
    };
  }

  restore(): void {
    if (this.originalConsoleError) {
      console.error = this.originalConsoleError;
    }
    this.isInitialized = false;
  }
}

export const pdfScrollFix = new PDFScrollFix();
