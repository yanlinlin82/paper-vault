/**
 * PDF Core Module - Message communication bridge between parent and iframe.
 * Handles initialization, postMessage communication, and built-in commands.
 */

import { hydratePdfHistory } from "./viewer-state";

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
  pdfLoadingTask?: { promise?: Promise<any> };
}

const DEFAULT_LOAD_ERROR = "Failed to load the PDF document.";

/** Compose a readable message from a `documenterror` event or load rejection. */
function loadErrorMessage(source: any): string {
  if (typeof source === "string") {
    return source;
  }
  const localized = typeof source?.message === "string" ? source.message : "";
  const reason = source?.reason;
  const detail =
    typeof reason === "string"
      ? reason
      : typeof reason?.message === "string"
        ? reason.message
        : "";
  return [localized, detail].filter(Boolean).join(" — ") || DEFAULT_LOAD_ERROR;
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
  private _readyPoller: number | null = null;
  private _reportedReady: boolean = false;
  private messageHandlers: Map<string, (data: any) => void> = new Map();
  private keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  private visibilityHandler: (() => void) | null = null;
  private zoomHandler: ((event: any) => void) | null = null;
  private errorHandler: ((event: any) => void) | null = null;
  private errorBus: any = null;
  private _errorHookAttached: boolean = false;
  private _reportedError: boolean = false;
  private _isFailed: boolean = false;

  init(): void {
    this.attachLoadErrorHandling();
    this.waitForPdfApp();
    this.setupMessageListener();
    this.setupKeyForwarding();
    this.setupVisibilityResume();
  }

  private checkPdfReady(): void {
    if (this._isReady || this._isFailed) return;
    this.attachLoadErrorHandling();
    try {
      if (
        window.PDFViewerApplication?.initialized &&
        window.PDFViewerApplication?.pdfDocument &&
        document.querySelectorAll(".textLayer").length > 0
      ) {
        this.pdfApp = window.PDFViewerApplication!;
        this._isReady = true;
        if (this._readyPoller !== null) {
          window.clearInterval(this._readyPoller);
          this._readyPoller = null;
        }
        this.onPdfReady();
      }
    } catch {
      // Keep polling; readiness will recover once the viewer renders.
    }
  }

  /**
   * Poll until the pdf.js viewer has rendered its first page (a ``.textLayer``
   * exists) and signal the parent.
   *
   * The poller is unbounded and re-armed on ``visibilitychange`` so that a PDF
   * whose initial render was throttled while the window/tab was backgrounded
   * (or hidden behind an inactive paper tab) still reports ready once it is
   * actually rendered.  A one-shot bounded poll that gives up on timeout would
   * leave the parent stuck on "Loading PDF...".
   */
  private waitForPdfApp(): void {
    if (this._isReady || this._isFailed || this._readyPoller !== null) return;
    this.checkPdfReady();
    if (!this._isReady && !this._isFailed) {
      this._readyPoller = window.setInterval(() => this.checkPdfReady(), 200);
    }
  }

  private stopReadyPoller(): void {
    if (this._readyPoller !== null) {
      window.clearInterval(this._readyPoller);
      this._readyPoller = null;
    }
  }

  /**
   * Report a failed document load to the parent.
   *
   * pdf.js 6 dispatches `documenterror` but its own viewer renders no error
   * UI, so a corrupt or truncated PDF leaves a blank iframe. Without this
   * signal the parent keeps its "Loading PDF..." overlay forever.
   */
  private attachLoadErrorHandling(): void {
    if (this._errorHookAttached) return;
    const app = window.PDFViewerApplication;
    if (!app) return;
    this._errorHookAttached = true;

    this.errorHandler = (event: any) => this.reportLoadError(event);
    this.errorBus = app.eventBus ?? null;
    this.errorBus?.on?.("documenterror", this.errorHandler);

    // A failure that happened before this hook was attached is still
    // observable as a rejected loading-task promise.
    app.pdfLoadingTask?.promise?.catch?.((reason: unknown) =>
      this.reportLoadError({ reason }),
    );
  }

  private reportLoadError(source: any): void {
    if (this._reportedError || this._isReady) return;
    this._reportedError = true;
    this._isFailed = true;
    this.stopReadyPoller();
    this.notifyParent("PDF_VIEWER_ERROR", { message: loadErrorMessage(source) });
  }

  private setupVisibilityResume(): void {
    this.visibilityHandler = (): void => {
      if (!document.hidden && !this._isReady) {
        // The browser may have throttled the load while the window/tab was
        // backgrounded; force an immediate re-check so the parent's loading
        // state clears as soon as the viewer is actually ready.
        this.checkPdfReady();
      }
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);
  }

  private onPdfReady(): void {
    if (!this.pdfApp) return;
    // Report ready exactly once; the parent re-invokes init() when other
    // tabs are opened, so re-reports here would be harmless but redundant.
    if (!this._reportedReady) {
      this._reportedReady = true;
      this.notifyParent("PDF_VIEWER_READY", {
        numPages: this.pdfApp.pagesCount || 0,
      });
    }
    this.setupTextSelectionListener();
    this.setupZoomTracking();
  }

  /**
   * Report the effective zoom back to the parent.
   *
   * Zoom can be set as a preset (e.g. "page-width") whose numeric scale the
   * parent cannot derive. Without this, clicking "fit width" resizes the page
   * while the toolbar percentage stays stale. pdf.js fires "scalechanging"
   * for both preset and numeric changes, including a preset that resolves to
   * the current scale.
   */
  private setupZoomTracking(): void {
    const eventBus = this.pdfApp?.eventBus;
    if (!eventBus || this.zoomHandler) return;
    this.zoomHandler = (event: any): void => {
      if (typeof event?.scale === "number") {
        this.notifyParent("ZOOM_CHANGED", { scale: event.scale });
      }
    };
    eventBus.on("scalechanging", this.zoomHandler);
  }

  private teardownZoomTracking(): void {
    if (this.zoomHandler) {
      this.pdfApp?.eventBus?.off?.("scalechanging", this.zoomHandler);
      this.zoomHandler = null;
    }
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
    this.stopReadyPoller();
    if (this.errorBus && this.errorHandler) {
      this.errorBus.off?.("documenterror", this.errorHandler);
    }
    this.errorBus = null;
    this.errorHandler = null;
    this._errorHookAttached = false;
    if (this.visibilityHandler) {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this.teardownZoomTracking();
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
      // Only the embedding app may drive the viewer; ignore any other frame
      // that obtained a handle to this window.
      if (event.source !== window.parent) return;
      const { type, data } = event.data || {};
      try {
        // Hydration must land before the viewer reads pdf.js's own history
        // while loading the document, i.e. before PDF_VIEWER_READY.
        if (type === "HYDRATE_PDF_STATE") {
          hydratePdfHistory(data?.history);
          return;
        }
        if (!this._isReady || !this.pdfApp) {
          if (type === "PING") {
            this.notifyParent("PONG", { ready: this._isReady });
          }
          return;
        }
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
