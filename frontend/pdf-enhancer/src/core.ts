/**
 * PDF Core Module - Message communication bridge between parent and iframe.
 * Handles initialization, postMessage communication, and built-in commands.
 */

interface PDFApplication {
  initialized: boolean;
  pdfDocument: any;
  pagesCount: number;
  page: number;
  pdfViewer: {
    currentScaleValue: string | number;
    currentPageNumber?: number;
    pagesRotation?: number;
  };
  pdfSidebar?: any;
  eventBus?: any;
}

declare global {
  interface Window {
    PDFViewerApplication?: PDFApplication;
    pdfCore?: PDFCore;
  }
}

export class PDFCore {
  private pdfApp: PDFApplication | null = null;
  private _isReady: boolean = false;
  private messageHandlers: Map<string, (data: any) => void> = new Map();
  private keydownHandler: ((event: KeyboardEvent) => void) | null = null;

  init(): void {
    this.waitForPdfApp();
    this.setupMessageListener();
    this.setupKeyForwarding();
  }

  private waitForCondition(
    condition: () => boolean,
    callback: () => void,
    timeout: number = 30000,
  ): void {
    const startTime = Date.now();
    let isCompleted = false;

    const check = (): void => {
      if (isCompleted) return;
      try {
        if (condition()) {
          isCompleted = true;
          callback();
        } else if (Date.now() - startTime < timeout) {
          setTimeout(check, 100);
        } else {
          isCompleted = true;
          console.warn("[PDF Core] Condition timeout after", timeout, "ms");
        }
      } catch (error) {
        if (Date.now() - startTime < timeout) {
          setTimeout(check, 200);
        } else {
          isCompleted = true;
        }
      }
    };
    check();
  }

  private waitForPdfApp(): void {
    this.waitForCondition(
      () =>
        window.PDFViewerApplication?.initialized &&
        window.PDFViewerApplication?.pdfDocument &&
        document.querySelectorAll(".textLayer").length > 0,
      () => {
        this.pdfApp = window.PDFViewerApplication!;
        this._isReady = true;
        this.onPdfReady();
      },
    );
  }

  private onPdfReady(): void {
    if (!this.pdfApp) return;
    this.notifyParent("PDF_VIEWER_READY", {
      numPages: this.pdfApp.pagesCount || 0,
    });
    this.setupTextSelectionListener();
  }

  /**
   * Forward keys owned by the parent app to it.
   *
   * Keydown events inside this iframe never propagate to the parent
   * document, so the parent's global shortcuts (e.g. Ctrl+W to close the
   * active paper tab) would not fire while the PDF viewer has focus.
   * In the Electron app the main process already intercepts Ctrl+W at the
   * webContents level (electron/main.ts) before the page sees it, so this
   * listener only fires when the viewer runs without Electron (browser dev).
   * Only keys the parent handles are forwarded; pdf.js native keys
   * (arrows, Ctrl+F, Ctrl+=/- zoom, ...) are intentionally left alone.
   */
  private setupKeyForwarding(): void {
    this.keydownHandler = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "w"
      ) {
        event.preventDefault();
        this.notifyParent("KEYDOWN", {
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        });
      }
    };
    document.addEventListener("keydown", this.keydownHandler);
  }

  /**
   * Remove listeners attached by this instance. The iframe document is
   * discarded on navigation, but tests (and any reuse of the viewer)
   * need a way to tear down cleanly.
   */
  destroy(): void {
    if (this.keydownHandler) {
      document.removeEventListener("keydown", this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  private setupTextSelectionListener(): void {
    document.addEventListener("mouseup", () => {
      setTimeout(() => {
        const selection = window.getSelection();
        if (selection && selection.toString().trim()) {
          this.notifyParent("TEXT_SELECTED", {
            text: selection.toString().trim(),
            hasSelection: true,
          });
        }
      }, 100);
    });
  }

  private setupMessageListener(): void {
    window.addEventListener("message", (event: MessageEvent) => {
      if (!this._isReady || !this.pdfApp) {
        if (event.data?.type === "PING") {
          this.notifyParent("PONG", { ready: this._isReady });
        }
        return;
      }

      const { type, data } = event.data || {};
      try {
        if (this.messageHandlers.has(type)) {
          this.messageHandlers.get(type)!(data);
        } else {
          this.handleBuiltinMessage(type, data);
        }
      } catch (error) {
        this.notifyParent("PDF_ERROR", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  private handleBuiltinMessage(type: string, data: any): void {
    if (!this.pdfApp) return;

    switch (type) {
      case "GO_TO_PAGE":
        if (data?.pageNumber > 0 && data.pageNumber <= this.pdfApp.pagesCount) {
          this.pdfApp.page = data.pageNumber;
        }
        break;

      case "SET_ZOOM":
        if (data?.zoom) {
          this.pdfApp.pdfViewer.currentScaleValue = data.zoom;
        }
        break;

      case "SET_ROTATION":
        if (data?.rotation !== undefined && this.pdfApp?.pdfViewer) {
          this.pdfApp.pdfViewer.pagesRotation = data.rotation;
        }
        break;

      default:
        break;
    }
  }

  registerMessageHandler(type: string, handler: (data: any) => void): void {
    this.messageHandlers.set(type, handler);
  }

  unregisterMessageHandler(type: string): void {
    this.messageHandlers.delete(type);
  }

  notifyParent(type: string, data?: any): void {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type, data }, "*");
    }
  }

  getPdfApp(): PDFApplication | null {
    return this.pdfApp;
  }

  isReady(): boolean {
    return this._isReady;
  }
}

export const pdfCore = new PDFCore();
