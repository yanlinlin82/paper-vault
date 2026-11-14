import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  type MouseEvent,
} from "react";

import type {
  AnnotationStore,
  Annotation,
  TextHighlight,
  FreeAnnotation,
  AnnotationRect,
  PdfNote,
} from "../types";
import { fetchAnnotations, saveAnnotations, translateText } from "../api";
import { useDebouncedSave } from "../useDebouncedSave";

/* ================================================================
   pdf.js web viewer URL resolution
   - Dev:  served by Vite from frontend/public/vendor/pdfjs/ (same origin)
   - Prod: served by the backend from /static/vendor/pdfjs/
   ================================================================ */

function getViewerBaseUrl(): string {
  // In Vite dev mode, pdf.js files are served from frontend/public/vendor/pdfjs/
  // by the Vite dev server (same origin).
  if (import.meta.env.DEV) {
    return "/vendor/pdfjs/web/viewer.html";
  }
  // In production (Electron packaged), the frontend is loaded from file://.
  // The iframe must load from the backend's HTTP server.
  const apiUrl = (window as any).electronAPI?.apiUrl || "";
  const base = apiUrl.replace(/\/api\/?$/, "");
  return `${base}/static/vendor/pdfjs/web/viewer.html`;
}

interface Props {
  url: string;
  filename: string;
  paperKey: string;
  onSaveNote?: (
    note: {
      pageNumber: number;
      selectedText: string;
      translatedText: string;
    },
    switchTab?: boolean,
  ) => void;
  selectTarget?: { pageNumber: number; text: string } | null;
  pdfNotes?: PdfNote[];
  /** False when the viewer is mounted in a hidden tab. */
  active?: boolean;
}

const ANNOTATION_COLORS = [
  "#FFEE58",
  "#9CCC65",
  "#42A5F5",
  "#EF5350",
  "#FFA726",
  "#AB47BC",
  "#26C6DA",
  "#EC407A",
];

let idCounter = 0;
function uid(): string {
  idCounter += 1;
  return `ann_${Date.now()}_${idCounter}`;
}

function nowISO(): string {
  return new Date().toISOString();
}

/* ================================================================
   Floating popup state
   ================================================================ */

interface PopupState {
  mode: "new-highlight" | "new-free" | "edit-highlight";
  pageNumber: number;
  x: number;
  y: number;
  rawRects?: AnnotationRect[];
  selectedText?: string;
  annotationId?: string;
  color?: string;
  note?: string;
  /** Free annotation: relative position on page (0-1) */
  relX?: number;
  relY?: number;
}

interface PinnedPopupData {
  id: string;
  pageNumber: number;
  selectedText: string;
  translatedText: string;
  x: number;
  y: number;
  tab: "original" | "translation";
}

/* ================================================================
   Component
   ================================================================ */

export default function PdfViewer({
  url,
  filename,
  paperKey,
  onSaveNote,
  selectTarget,
  pdfNotes,
  active = true,
}: Props) {
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1.0);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAnnotations, setShowAnnotations] = useState(true);

  // Search state
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Annotation state
  const [store, setStore] = useState<AnnotationStore>({
    formatVersion: 1,
    annotations: [],
  });
  const [annLoaded, setAnnLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Popup state
  const [popup, setPopup] = useState<PopupState | null>(null);
  const [noteText, setNoteText] = useState("");
  const [freeText, setFreeText] = useState("");
  const [selectedColor, setSelectedColor] = useState(ANNOTATION_COLORS[0]);
  const [translating, setTranslating] = useState(false);
  const [translation, setTranslation] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState(false);
  const [popupTab, setPopupTab] = useState<"original" | "translation">(
    "translation",
  );
  const [pinnedPopups, setPinnedPopups] = useState<PinnedPopupData[]>([]);

  // Right-click context menu on existing highlights
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    annotationId: string;
    text: string;
    color: string;
    note?: string;
    pageNumber: number;
  } | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [readerReady, setReaderReady] = useState(false);
  const suppressSyncRef = useRef(false);
  const dragStateRef = useRef<
    Record<
      string,
      {
        dragging: boolean;
        startX: number;
        startY: number;
        startLeft: number;
        startTop: number;
      }
    >
  >({});

  // Persistence keys
  const zoomKey = useMemo(
    () => `pdf-zoom:${paperKey}:${filename}`,
    [paperKey, filename],
  );
  const pinnedKey = useMemo(
    () => `pdf-pinned:${paperKey}:${filename}`,
    [paperKey, filename],
  );

  /* ---- Viewer URL ---- */
  const viewerUrl = useMemo(() => {
    const params = new URLSearchParams();
    // pdf.js validates that the file URL matches the viewer's origin.
    // In dev mode the iframe is same-origin with Vite, so use a relative path.
    const fileUrl = import.meta.env.DEV
      ? url.replace(/^https?:\/\/[^/]+/, "")
      : url;
    params.append("file", fileUrl);
    return `${getViewerBaseUrl()}?${params.toString()}`;
  }, [url]);

  /* ---- Send message to iframe ---- */
  const viewerOrigin = useMemo(() => {
    try {
      return new URL(getViewerBaseUrl(), window.location.href).origin;
    } catch {
      return "";
    }
  }, []);

  const postMessage = useCallback((type: string, data?: any) => {
    if (iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        { type, data },
        viewerOrigin || "*",
      );
    }
  }, [viewerOrigin]);

  /* ---- Handle messages from iframe ---- */
  const handleMessage = useCallback(
    (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      // Only accept messages from the viewer's own origin; a navigated iframe
      // must not be able to forge annotation data.
      if (viewerOrigin && event.origin !== viewerOrigin) return;

      const { type, data } = event.data || {};
      switch (type) {
        case "PDF_VIEWER_READY":
          setReaderReady(true);
          setNumPages(data?.numPages || 0);
          setLoading(false);
          break;

        case "PDF_VIEWER_ERROR":
          // Keep `loading` true so the overlay shows this message instead of
          // leaving the spinner on a PDF that will never render.
          setLoadError(
            data?.message
              ? `Failed to load PDF: ${data.message}`
              : "Failed to load PDF.",
          );
          break;

        case "PAGE_CHANGED":
          setCurrentPage(data?.pageNumber || 1);
          setPageInput(String(data?.pageNumber || 1));
          break;

        case "ZOOM_CHANGED":
          if (data?.scale) setZoom(data.scale);
          break;

        case "SELECTION_MADE": {
          console.log(
            "[handleMessage] SELECTION_MADE, text:",
            data?.text?.slice(0, 50),
            "page:",
            data?.pageNumber,
            "rects:",
            data?.rects?.length,
          );
          if (popup) {
            console.log(
              "[handleMessage] SELECTION_MADE ignored - popup already open",
            );
            return;
          }
          setSelectedColor(ANNOTATION_COLORS[0]);
          setNoteText("");
          setTranslation(null);
          setTranslationError(false);
          setCtxMenu(null);
          setPopup({
            mode: "new-highlight",
            pageNumber: data.pageNumber,
            x: (event as any).x ?? window.innerWidth / 2,
            y: (event as any).y ?? window.innerHeight / 2,
            rawRects: data.rects || [],
            selectedText: data.text,
          });
          break;
        }

        case "DOUBLE_CLICK": {
          if (popup) return;
          setCtxMenu(null);
          setSelectedColor(ANNOTATION_COLORS[0]);
          setFreeText("");
          setPopup({
            mode: "new-free",
            pageNumber: data.pageNumber,
            x: data.x,
            y: data.y,
            relX: data.relX,
            relY: data.relY,
          });
          break;
        }

        case "HIGHLIGHT_CLICKED": {
          setCtxMenu(null);
          setSelectedColor(data.color);
          setNoteText(data.note || "");
          setPopup({
            mode: "edit-highlight",
            pageNumber: data.pageNumber,
            x: data.clientX,
            y: data.clientY,
            annotationId: data.id,
            selectedText: data.text,
          });
          break;
        }

        case "FREE_ANNOTATION_CLICKED": {
          setCtxMenu(null);
          setSelectedColor(data.color);
          setNoteText(data.text);
          setPopup({
            mode: "edit-highlight",
            pageNumber: data.pageNumber,
            x: data.clientX,
            y: data.clientY,
            annotationId: data.id,
            selectedText: data.text,
          });
          break;
        }

        case "HIGHLIGHT_CONTEXT_MENU": {
          setCtxMenu({
            x: data.clientX,
            y: data.clientY,
            annotationId: data.id,
            text: data.text,
            color: data.color,
            note: data.note,
            pageNumber: data.pageNumber,
          });
          break;
        }

        case "ANNOTATIONS_CHANGED": {
          suppressSyncRef.current = true;
          setStore(data);
          setDirty(true);
          break;
        }

        case "KEYDOWN": {
          // The pdf.js iframe swallows keydown events while it has focus,
          // so app-level shortcuts (Ctrl+W close tab) never reach the
          // parent's window/document listeners. In the Electron app the
          // main process intercepts Ctrl+W via before-input-event instead;
          // this path covers non-Electron (browser dev) runs. Re-dispatch
          // the forwarded key on the document so the existing handlers
          // (App.tsx) run unchanged.
          if (!data) break;
          document.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: data.key,
              ctrlKey: !!data.ctrlKey,
              metaKey: !!data.metaKey,
              altKey: !!data.altKey,
              shiftKey: !!data.shiftKey,
            }),
          );
          break;
        }

        case "SEARCH_RESULTS":
          setMatchCount(data.totalMatches);
          setCurrentMatchIdx(0);
          break;

        case "SEARCH_NAVIGATED":
          setCurrentMatchIdx(data.index + 1);
          break;

        case "SEARCH_CLEARED":
          setMatchCount(0);
          setCurrentMatchIdx(0);
          break;

        default:
          break;
      }
    },
    [popup, viewerOrigin],
  );

  /* ---- Iframe load: inject enhancer script ---- */
  const handleIframeLoad = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe?.contentDocument) return;

    // Hide pdf.js built-in annotation editing tools and unnecessary buttons.
    // We provide our own annotation UI.
    const style = iframe.contentDocument.createElement("style");
    style.textContent = `
      #editorHighlight,
      #editorHighlightButton,
      #editorFreeText,
      #editorFreeTextButton,
      #editorInk,
      #editorInkButton,
      #editorStamp,
      #editorStampButton,
      #editorModeButtons,
      #editorModeSeparator,
      #secondaryOpenFile,
      #viewBookmark {
        display: none !important;
      }
    `;
    iframe.contentDocument.head.appendChild(style);

    // Inject pdf-enhancer
    const script = iframe.contentDocument.createElement("script");
    script.type = "text/javascript";
    if (import.meta.env.DEV) {
      script.src = "/vendor/pdfjs/inject/pdf-enhancer.iife.js";
    } else {
      const apiUrl = (window as any).electronAPI?.apiUrl || "";
      const base = apiUrl.replace(/\/api\/?$/, "");
      script.src = `${base}/static/vendor/pdfjs/inject/pdf-enhancer.iife.js`;
    }
    // Without the enhancer the viewer never sends PDF_VIEWER_READY, so the
    // iframe stays hidden behind an endless "Loading PDF...". Surface the
    // failure instead of leaving it unexplained.
    script.onerror = () => {
      console.error(
        "[PdfViewer] failed to load pdf-enhancer; run 'npm run build:pdf-enhancer'",
      );
      setLoadError("Failed to initialize the PDF viewer.");
    };
    iframe.contentDocument.head.appendChild(script);
  }, []);

  /* ---- Load annotations ---- */
  useEffect(() => {
    let cancelled = false;
    setAnnLoaded(false);
    setStore({ formatVersion: 1, annotations: [] });

    fetchAnnotations(paperKey, filename)
      .then((data) => {
        if (cancelled) return;
        setStore(data);
        setAnnLoaded(true);
      })
      .catch(() => {
        // Do not enable saving on a failed load: the next autosave would
        // replace the stored annotations with an empty set.
        if (cancelled) return;
        setAnnLoaded(false);
        setDirty(false);
      });

    return () => {
      cancelled = true;
    };
  }, [paperKey, filename]);

  /* ---- Sync annotations to iframe when loaded or changed ---- */
  useEffect(() => {
    if (!annLoaded || !readerReady || suppressSyncRef.current) {
      suppressSyncRef.current = false;
      return;
    }
    console.log(
      "[sync] sending SET_ANNOTATIONS, count:",
      store.annotations.length,
    );
    postMessage("SET_ANNOTATIONS", store);
  }, [annLoaded, readerReady, store, postMessage]);

  /* ---- Debounced auto-save (flushes pending edits on unmount / target change) ---- */
  const saveAnnotationsNow = useCallback(
    () =>
      saveAnnotations(paperKey, filename, store).then((ok) => {
        if (ok) setDirty(false);
      }),
    [paperKey, filename, store],
  );

  useDebouncedSave({
    dirty: dirty && annLoaded,
    delayMs: 800,
    save: saveAnnotationsNow,
    identity: [paperKey, filename],
  });

  /* ---- Listen to messages from iframe ---- */
  useEffect(() => {
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [handleMessage]);

  /* ---- Persist zoom ---- */
  useEffect(() => {
    localStorage.setItem(zoomKey, String(zoom));
  }, [zoom, zoomKey]);

  /* ---- Restore pinned popups ---- */
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(pinnedKey) || "[]");
      if (Array.isArray(saved) && saved.length > 0) {
        setPinnedPopups(saved);
      }
    } catch {
      // ignore
    }
  }, [pinnedKey]);

  /* ---- Reset when URL changes ---- */
  useEffect(() => {
    const savedZoom = localStorage.getItem(zoomKey);
    setZoom(savedZoom ? Number(savedZoom) : 1.0);
    setRotation(0);
    setLoading(true);
    setLoadError(null);
    setPopup(null);
    setTranslation(null);
    setPopupTab("translation");
    setReaderReady(false);
  }, [url, zoomKey]);

  /* ---- Sync rotation to iframe ---- */
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe?.contentWindow) return;
    // Use pdf.js built-in rotation API
    iframe.contentWindow.postMessage(
      { type: "SET_ROTATION", data: { rotation } },
      viewerOrigin || "*",
    );
  }, [rotation, viewerOrigin]);

  /* ---- Annotation helpers ---- */
  const addAnnotation = useCallback((ann: Annotation) => {
    setStore((prev) => ({
      ...prev,
      annotations: [...prev.annotations, ann],
    }));
    setDirty(true);
  }, []);

  const updateAnnotation = useCallback(
    (id: string, patch: Partial<Annotation>) => {
      setStore((prev) => ({
        ...prev,
        annotations: prev.annotations.map((a) =>
          a.id === id
            ? ({ ...a, ...patch, updated: nowISO() } as Annotation)
            : a,
        ),
      }));
      setDirty(true);
    },
    [],
  );

  const deleteAnnotation = useCallback((id: string) => {
    setStore((prev) => ({
      ...prev,
      annotations: prev.annotations.filter((a) => a.id !== id),
    }));
    setDirty(true);
  }, []);

  /* ---- Cancel popup ---- */
  const closePopup = useCallback(() => {
    setPopup(null);
    setTranslation(null);
    setTranslationError(false);
    setPopupTab("translation");
    window.getSelection()?.removeAllRanges();
  }, []);

  /* ---- Translate ---- */
  const handleTranslate = useCallback(async () => {
    if (!popup || !popup.selectedText) return;
    setTranslating(true);
    setTranslationError(false);
    try {
      const result = await translateText({ text: popup.selectedText });
      setTranslation(result.translated_text);
    } catch {
      // Keep the failure out of `translation`: it must never be auto-saved as
      // a PDF note or pinned as if it were a real translation.
      setTranslation(null);
      setTranslationError(true);
    } finally {
      setTranslating(false);
    }
  }, [popup]);

  /* ---- Confirm highlight with color ---- */
  const confirmHighlightWithColor = useCallback(
    (color: string | null) => {
      console.log(
        "[confirmHighlightWithColor] called, color:",
        color,
        "popup:",
        popup?.mode,
      );
      if (!popup || popup.mode !== "new-highlight" || !popup.rawRects) {
        console.log("[confirmHighlightWithColor] early return - invalid state");
        return;
      }

      const existing = store.annotations.find(
        (a) =>
          a.type === "highlight" &&
          a.pageNumber === popup.pageNumber &&
          a.text === popup.selectedText,
      ) as TextHighlight | undefined;

      if (color === null) {
        if (existing) deleteAnnotation(existing.id);
        closePopup();
        return;
      }

      if (existing) {
        console.log("[confirmHighlightWithColor] updating existing highlight");
        updateAnnotation(existing.id, { color } as Partial<TextHighlight>);
      } else {
        const ann: TextHighlight = {
          id: uid(),
          type: "highlight",
          pageNumber: popup.pageNumber,
          rects: popup.rawRects,
          text: popup.selectedText || "",
          color,
          created: nowISO(),
          updated: nowISO(),
        };
        console.log(
          "[confirmHighlightWithColor] creating new highlight:",
          ann.id,
          "page:",
          ann.pageNumber,
          "rects:",
          ann.rects.length,
        );
        addAnnotation(ann);
      }

      if (translation && !translationError && onSaveNote) {
        onSaveNote({
          pageNumber: popup.pageNumber,
          selectedText: popup.selectedText || "",
          translatedText: translation,
        });
      }
      closePopup();
    },
    [
      popup,
      store.annotations,
      addAnnotation,
      updateAnnotation,
      deleteAnnotation,
      translation,
      onSaveNote,
      closePopup,
    ],
  );

  /* ---- Confirm free annotation ---- */
  const confirmFree = useCallback(() => {
    if (!popup || popup.mode !== "new-free" || !freeText.trim()) return;
    const ann: FreeAnnotation = {
      id: uid(),
      type: "free",
      pageNumber: popup.pageNumber,
      x: popup.relX ?? 0.5,
      y: popup.relY ?? 0.3,
      text: freeText.trim(),
      color: selectedColor,
      created: nowISO(),
      updated: nowISO(),
    };
    addAnnotation(ann);
    closePopup();
  }, [popup, freeText, selectedColor, addAnnotation, closePopup]);

  /* ---- Save edited note ---- */
  const saveNote = useCallback(() => {
    if (!popup || !popup.annotationId) return;
    updateAnnotation(popup.annotationId, {
      note: noteText || undefined,
    } as Partial<TextHighlight>);
    closePopup();
  }, [popup, noteText, updateAnnotation, closePopup]);

  /* ---- Delete from popup ---- */
  const handleDeleteFromPopup = useCallback(() => {
    if (!popup?.annotationId) return;
    deleteAnnotation(popup.annotationId);
    closePopup();
  }, [popup, deleteAnnotation, closePopup]);

  /* ---- Context menu actions ---- */
  const ctxMenuEdit = useCallback(() => {
    if (!ctxMenu) return;
    setSelectedColor(ctxMenu.color);
    setNoteText(ctxMenu.note || "");
    setPopup({
      mode: "edit-highlight",
      pageNumber: ctxMenu.pageNumber,
      x: ctxMenu.x,
      y: ctxMenu.y,
      annotationId: ctxMenu.annotationId,
      selectedText: ctxMenu.text,
    });
    setCtxMenu(null);
  }, [ctxMenu]);

  const ctxMenuDelete = useCallback(() => {
    if (!ctxMenu) return;
    deleteAnnotation(ctxMenu.annotationId);
    setCtxMenu(null);
  }, [ctxMenu, deleteAnnotation]);

  /* ---- Toggle pin ---- */
  const togglePin = useCallback(() => {
    if (!popup || !popup.selectedText || !translation) return;

    const alreadyPinned = pinnedPopups.find((p) => p.id === popup.annotationId);
    if (alreadyPinned) {
      setPinnedPopups((prev) => {
        const next = prev.filter((p) => p.id !== popup.annotationId);
        localStorage.setItem(pinnedKey, JSON.stringify(next));
        return next;
      });
      return;
    }

    const newPinned: PinnedPopupData = {
      id: popup.annotationId || uid(),
      pageNumber: popup.pageNumber,
      selectedText: popup.selectedText,
      translatedText: translation,
      x: popup.x,
      y: popup.y,
      tab: "translation",
    };
    setPinnedPopups((prev) => {
      const next = [...prev, newPinned];
      localStorage.setItem(pinnedKey, JSON.stringify(next));
      return next;
    });
  }, [popup, pinnedPopups, pinnedKey, translation]);

  /* ---- Pinned drag handlers ---- */
  const handlePinnedDragStart = useCallback(
    (id: string) => (e: MouseEvent) => {
      e.preventDefault();
      dragStateRef.current[id] = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startLeft: e.clientX,
        startTop: e.clientY,
      };
    },
    [],
  );

  useEffect(() => {
    const handleMouseMove = (e: globalThis.MouseEvent) => {
      for (const [id, state] of Object.entries(dragStateRef.current)) {
        if (!state.dragging) continue;
        const dx = e.clientX - state.startX;
        const dy = e.clientY - state.startY;
        setPinnedPopups((prev) =>
          prev.map((p) =>
            p.id === id
              ? { ...p, x: state.startLeft + dx, y: state.startTop + dy }
              : p,
          ),
        );
      }
    };
    const handleMouseUp = () => {
      for (const [id, state] of Object.entries(dragStateRef.current)) {
        if (state.dragging) {
          state.dragging = false;
          // persist positions
          setPinnedPopups((prev) => {
            localStorage.setItem(pinnedKey, JSON.stringify(prev));
            return prev;
          });
        }
      }
    };
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [pinnedKey]);

  /* ---- Page navigation ---- */
  const goToPage = useCallback(
    (p: number) => {
      const clamped = Math.max(1, Math.min(p, numPages));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      postMessage("GO_TO_PAGE", { pageNumber: clamped });
    },
    [numPages, postMessage],
  );

  const nextPage = useCallback(
    () => goToPage(currentPage + 1),
    [goToPage, currentPage],
  );
  const prevPage = useCallback(
    () => goToPage(currentPage - 1),
    [goToPage, currentPage],
  );

  const handlePageInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        const p = parseInt(pageInput, 10);
        if (!isNaN(p)) goToPage(p);
      }
    },
    [pageInput, goToPage],
  );

  /* ---- Zoom controls ---- */
  const zoomIn = useCallback(() => {
    const newZoom = Math.min(zoom * 1.2, 5.0);
    setZoom(newZoom);
    postMessage("SET_ZOOM", { zoom: String(newZoom) });
  }, [zoom, postMessage]);

  const zoomOut = useCallback(() => {
    const newZoom = Math.max(zoom / 1.2, 0.25);
    setZoom(newZoom);
    postMessage("SET_ZOOM", { zoom: String(newZoom) });
  }, [zoom, postMessage]);

  const zoomFit = useCallback(() => {
    postMessage("SET_ZOOM", { zoom: "page-width" });
  }, [postMessage]);

  /* ---- Rotation ---- */
  const rotateLeft = useCallback(
    () => setRotation((r) => (r - 90 + 360) % 360),
    [],
  );
  const rotateRight = useCallback(() => setRotation((r) => (r + 90) % 360), []);

  /* ---- Search ---- */
  const nextMatch = useCallback(
    () => postMessage("SEARCH_NEXT"),
    [postMessage],
  );
  const prevMatch = useCallback(
    () => postMessage("SEARCH_PREV"),
    [postMessage],
  );

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) {
          if (searchQuery.trim()) {
            postMessage("SEARCH", { query: searchQuery.trim() });
          }
        } else {
          nextMatch();
        }
      } else if (e.key === "Escape") {
        setShowSearch(false);
        setSearchQuery("");
        postMessage("CLEAR_SEARCH");
      }
    },
    [searchQuery, nextMatch, postMessage],
  );

  // Auto-search on query change
  useEffect(() => {
    if (!showSearch) return;
    const timer = setTimeout(() => {
      if (searchQuery.trim()) {
        postMessage("SEARCH", { query: searchQuery.trim() });
      } else {
        postMessage("CLEAR_SEARCH");
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, showSearch, postMessage]);

  /* ---- Keyboard shortcuts ---- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!active) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;

      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setShowSearch(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
      if (e.key === "ArrowRight" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        nextPage();
      }
      if (e.key === "ArrowLeft" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        prevPage();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [nextPage, prevPage, active]);

  /* ---- selectTarget: navigate to page and highlight text ---- */
  useEffect(() => {
    if (!selectTarget || numPages === 0) return;
    goToPage(selectTarget.pageNumber);
    // Highlight the target text after a delay to let the page render
    const timer = setTimeout(() => {
      postMessage("SEARCH", { query: selectTarget.text });
    }, 1000);
    return () => clearTimeout(timer);
  }, [selectTarget, numPages, goToPage, postMessage]);

  /* ================================================================
     Render
     ================================================================ */

  return (
    <div className="pdf-viewer-container">
      {/* Toolbar */}
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-left">
          <button
            className="pdf-toolbar-btn"
            onClick={prevPage}
            disabled={currentPage <= 1}
            title="Previous page"
          >
            {"\u2039"}
          </button>
          <input
            className="pdf-page-input"
            type="text"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={handlePageInputKeyDown}
            title="Page number"
          />
          <span className="pdf-page-count">/ {numPages}</span>
          <button
            className="pdf-toolbar-btn"
            onClick={nextPage}
            disabled={currentPage >= numPages}
            title="Next page"
          >
            {"\u203a"}
          </button>
        </div>

        <div className="pdf-toolbar-center">
          <button
            className="pdf-toolbar-btn"
            onClick={zoomOut}
            title="Zoom out"
          >
            {"\u2212"}
          </button>
          <span className="pdf-zoom-label">{Math.round(zoom * 100)}%</span>
          <button className="pdf-toolbar-btn" onClick={zoomIn} title="Zoom in">
            +
          </button>
          <button
            className="pdf-toolbar-btn"
            onClick={zoomFit}
            title="Fit width"
          >
            {"\u2194"}
          </button>
          <button
            className="pdf-toolbar-btn"
            onClick={rotateLeft}
            title="Rotate left"
          >
            {"\u21BA"}
          </button>
          <button
            className="pdf-toolbar-btn"
            onClick={rotateRight}
            title="Rotate right"
          >
            {"\u21BB"}
          </button>
        </div>

        <div className="pdf-toolbar-right">
          <button
            className={`pdf-toolbar-btn${showAnnotations ? " active" : ""}`}
            onClick={() => setShowAnnotations((v) => !v)}
            title="Toggle annotations"
          >
            A
          </button>
          <button
            className={`pdf-toolbar-btn${showSearch ? " active" : ""}`}
            onClick={() => {
              setShowSearch((v) => !v);
              if (!showSearch) {
                setTimeout(() => searchInputRef.current?.focus(), 0);
              } else {
                postMessage("CLEAR_SEARCH");
              }
            }}
            title="Search (Ctrl+F)"
          >
            {"\u{1F50D}"}
          </button>
        </div>
      </div>

      {/* Search bar */}
      {showSearch && (
        <div className="pdf-search-bar">
          <input
            ref={searchInputRef}
            className="pdf-search-input"
            type="text"
            placeholder="Search PDF..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {matchCount > 0 && (
            <span className="pdf-search-count">
              {currentMatchIdx || 0} / {matchCount}
            </span>
          )}
          <button
            className="pdf-search-nav-btn"
            onClick={prevMatch}
            title="Previous match"
          >
            {"\u25B2"}
          </button>
          <button
            className="pdf-search-nav-btn"
            onClick={nextMatch}
            title="Next match"
          >
            {"\u25BC"}
          </button>
          <button
            className="pdf-search-close-btn"
            onClick={() => {
              setShowSearch(false);
              setSearchQuery("");
              postMessage("CLEAR_SEARCH");
            }}
          >
            {"\u2715"}
          </button>
        </div>
      )}

      {/* Iframe */}
      <div className="pdf-iframe-wrapper">
        {loading && (
          <div className="pdf-loading">
            {loadError ? (
              <span>{loadError}</span>
            ) : (
              <>
                <div className="pdf-loading-spinner" />
                <span>Loading PDF...</span>
              </>
            )}
          </div>
        )}
        <iframe
          ref={iframeRef}
          src={viewerUrl}
          className="pdf-iframe"
          onLoad={handleIframeLoad}
          style={{ opacity: loading ? 0 : 1 }}
          title="PDF Viewer"
        />
      </div>

      {/* Floating annotation popup */}
      {popup && (
        <div
          className="pdf-popup-overlay"
          onClick={closePopup}
          onKeyDown={(e) => {
            if (e.key === "Escape") closePopup();
          }}
        >
          <div
            ref={popupRef}
            className={`pdf-popup${translation ? " pdf-popup--wide" : ""}`}
            style={{
              position: "fixed",
              left: Math.max(
                8,
                Math.min(
                  popup.x,
                  window.innerWidth - (translation ? 400 : 280),
                ),
              ),
              top: Math.max(8, popup.y - 100),
              zIndex: 1000,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Color picker */}
            <div className="pdf-popup-colors">
              <span style={{ flex: 1 }} />
              {ANNOTATION_COLORS.map((c) => (
                <button
                  key={c}
                  className={`pdf-popup-color-btn ${selectedColor === c ? "selected" : ""}`}
                  style={{ backgroundColor: c }}
                  onClick={() => {
                    setSelectedColor(c);
                    if (popup.mode === "new-highlight") {
                      confirmHighlightWithColor(c);
                    } else if (
                      popup.mode === "edit-highlight" &&
                      popup.annotationId
                    ) {
                      updateAnnotation(popup.annotationId, {
                        color: c,
                      } as Partial<TextHighlight>);
                    }
                  }}
                  title={c}
                />
              ))}
              <button
                className="pdf-popup-color-btn pdf-popup-color-btn--remove"
                onClick={() => {
                  if (popup.mode === "new-highlight") {
                    confirmHighlightWithColor(null);
                  } else if (popup.mode === "edit-highlight") {
                    if (popup.annotationId) {
                      deleteAnnotation(popup.annotationId);
                    }
                    closePopup();
                  }
                }}
                title="Remove highlight"
              />
              <span style={{ flex: 1 }} />
              {translation && (
                <button
                  className="pdf-popup-pin-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePin();
                  }}
                  title="Pin"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="12"
                    height="12"
                    style={{ display: "block" }}
                  >
                    <path
                      d="M8 1C5.8 1 4 2.8 4 5c0 2.2 2 5 4 7 2-2 4-4.8 4-7 0-2.2-1.8-4-4-4z"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.2"
                    />
                    <circle
                      cx="8"
                      cy="5.3"
                      r="1.3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1"
                    />
                  </svg>
                </button>
              )}
            </div>

            {/* New highlight: translate */}
            {popup.mode === "new-highlight" && (
              <div className="pdf-popup-body">
                <div className="pdf-popup-translate">
                  {!translation && (
                    <button
                      className={`pdf-popup-translate-btn${translating ? " pdf-popup-translate-btn--loading" : ""}`}
                      onClick={handleTranslate}
                      disabled={translating}
                    >
                      {translating
                        ? "Translating"
                        : "Translate \u2192 \u4e2d\u6587"}
                    </button>
                  )}
                  {translationError && (
                    <div style={{ color: "var(--danger, #c33)", fontSize: "0.85rem" }}>
                      Translation failed. Try again.
                    </div>
                  )}
                  {translation && (
                    <>
                      <div className="pdf-popup-tab-bar">
                        <button
                          className={`pdf-popup-tab${popupTab === "original" ? " pdf-popup-tab--active" : ""}`}
                          onClick={() => setPopupTab("original")}
                        >
                          Original
                        </button>
                        <button
                          className={`pdf-popup-tab${popupTab === "translation" ? " pdf-popup-tab--active" : ""}`}
                          onClick={() => setPopupTab("translation")}
                        >
                          {"\u4e2d\u6587"}
                        </button>
                        <span style={{ flex: 1 }} />
                      </div>
                      <div className="pdf-popup-tab-content">
                        {popupTab === "original" ? (
                          <div className="pdf-popup-translate-result">
                            {popup.selectedText}
                          </div>
                        ) : (
                          <div className="pdf-popup-translate-result">
                            {translation}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                  {translation && onSaveNote && (
                    <button
                      className="pdf-popup-notes-btn"
                      onClick={() =>
                        onSaveNote(
                          {
                            pageNumber: popup.pageNumber,
                            selectedText: popup.selectedText || "",
                            translatedText: translation,
                          },
                          true,
                        )
                      }
                    >
                      + Add as notes
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* New free annotation */}
            {popup.mode === "new-free" && (
              <div className="pdf-popup-body">
                <textarea
                  className="pdf-popup-textarea"
                  placeholder="Type annotation text..."
                  value={freeText}
                  onChange={(e) => setFreeText(e.target.value)}
                  rows={3}
                  autoFocus
                />
                <div className="pdf-popup-actions">
                  <button className="btn btn-small" onClick={closePopup}>
                    Cancel
                  </button>
                  <button
                    className="btn btn-primary btn-small"
                    onClick={confirmFree}
                    disabled={!freeText.trim()}
                  >
                    Add
                  </button>
                </div>
              </div>
            )}

            {/* Edit highlight / free annotation */}
            {popup.mode === "edit-highlight" && (
              <div className="pdf-popup-body">
                {popup.selectedText && (
                  <div className="pdf-popup-text-preview">
                    &ldquo;{popup.selectedText.slice(0, 120)}
                    {popup.selectedText.length > 120 ? "..." : ""}&rdquo;
                  </div>
                )}
                <textarea
                  className="pdf-popup-textarea"
                  placeholder="Edit note..."
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  rows={2}
                  autoFocus
                />
                {pdfNotes &&
                  popup.selectedText &&
                  (() => {
                    const linked = pdfNotes.find(
                      (n) =>
                        n.pageNumber === popup.pageNumber &&
                        n.selectedText === popup.selectedText,
                    );
                    return linked ? (
                      <div className="pdf-popup-translate">
                        <div
                          className="pdf-popup-translate-result"
                          style={{ marginTop: 0 }}
                        >
                          {linked.translatedText}
                        </div>
                      </div>
                    ) : null;
                  })()}
                <div className="pdf-popup-actions">
                  <button
                    className="btn btn-danger btn-small"
                    onClick={handleDeleteFromPopup}
                  >
                    Delete
                  </button>
                  <div className="pdf-popup-actions-right">
                    <button className="btn btn-small" onClick={closePopup}>
                      Cancel
                    </button>
                    <button
                      className="btn btn-primary btn-small"
                      onClick={saveNote}
                    >
                      Save
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Highlight context menu (right-click) */}
      {ctxMenu && (
        <>
          <div
            className="pdf-context-menu-overlay"
            onClick={() => setCtxMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCtxMenu(null);
            }}
            tabIndex={-1}
            autoFocus
          />
          <div
            className="pdf-context-menu"
            style={{
              position: "fixed",
              left: Math.min(ctxMenu.x, window.innerWidth - 170),
              top: Math.min(ctxMenu.y, window.innerHeight - 96),
              zIndex: 999,
            }}
          >
          <button
            className="pdf-context-menu-item"
            onClick={ctxMenuEdit}
            title="Edit highlight"
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              style={{ display: "block", flexShrink: 0 }}
            >
              <path
                d="M11.3 1.7a2.4 2.4 0 0 1 3.4 3.4L5.5 14.3l-3.9.9.9-3.9z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
              />
            </svg>
            Edit
          </button>
          <button
            className="pdf-context-menu-item pdf-context-menu-item--danger"
            onClick={ctxMenuDelete}
            title="Delete highlight"
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              style={{ display: "block", flexShrink: 0 }}
            >
              <path
                d="M2 3.5h12M6.5 3V1.8h3V3M4 3.5l.6 10h6.8l.6-10M6.5 6.5v4.5M9.5 6.5v4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
            </svg>
            Delete
          </button>
          </div>
        </>
      )}

      {/* Pinned popups */}
      {pinnedPopups.map((pp) => (
        <div
          key={pp.id}
          className="pdf-pinned-popup"
          style={{
            position: "fixed",
            left: pp.x,
            top: pp.y,
            zIndex: 1001,
          }}
          onMouseDown={handlePinnedDragStart(pp.id)}
        >
          <div className="pdf-popup-colors">
            <span style={{ flex: 1 }} />
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c}
                className="pdf-popup-color-btn"
                style={{ backgroundColor: c }}
                onClick={(e) => {
                  e.stopPropagation();
                  const existing = store.annotations.find(
                    (a) =>
                      a.type === "highlight" &&
                      a.pageNumber === pp.pageNumber &&
                      a.text === pp.selectedText,
                  );
                  if (existing) {
                    updateAnnotation(existing.id, {
                      color: c,
                    } as Partial<TextHighlight>);
                  }
                }}
                title={c}
              />
            ))}
            <button
              className="pdf-popup-color-btn pdf-popup-color-btn--remove"
              onClick={(e) => {
                e.stopPropagation();
                const existing = store.annotations.find(
                  (a) =>
                    a.type === "highlight" &&
                    a.pageNumber === pp.pageNumber &&
                    a.text === pp.selectedText,
                );
                if (existing) {
                  deleteAnnotation(existing.id);
                }
                setPinnedPopups((prev) => prev.filter((p) => p.id !== pp.id));
              }}
              title="Remove highlight"
            />
            <span style={{ flex: 1 }} />
            <button
              className="pdf-popup-pin-btn pdf-popup-pin-btn--active"
              onClick={(e) => {
                e.stopPropagation();
                setPinnedPopups((prev) => {
                  const next = prev.filter((p) => p.id !== pp.id);
                  localStorage.setItem(pinnedKey, JSON.stringify(next));
                  return next;
                });
              }}
              title="Unpin"
            >
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                style={{ display: "block" }}
              >
                <path
                  d="M8 1C5.8 1 4 2.8 4 5c0 2.2 2 5 4 7 2-2 4-4.8 4-7 0-2.2-1.8-4-4-4z"
                  fill="currentColor"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
                <circle
                  cx="8"
                  cy="5.3"
                  r="1.3"
                  fill="#fff"
                  stroke="currentColor"
                  strokeWidth="0.8"
                />
              </svg>
            </button>
          </div>
          <div className="pdf-popup-tab-bar">
            <button
              className={`pdf-popup-tab${pp.tab === "original" ? " pdf-popup-tab--active" : ""}`}
              onClick={() => {
                setPinnedPopups((prev) =>
                  prev.map((p) =>
                    p.id === pp.id ? { ...p, tab: "original" as const } : p,
                  ),
                );
              }}
            >
              Original
            </button>
            <button
              className={`pdf-popup-tab${pp.tab === "translation" ? " pdf-popup-tab--active" : ""}`}
              onClick={() => {
                setPinnedPopups((prev) =>
                  prev.map((p) =>
                    p.id === pp.id ? { ...p, tab: "translation" as const } : p,
                  ),
                );
              }}
            >
              {"\u4e2d\u6587"}
            </button>
            <span style={{ flex: 1 }} />
          </div>
          <div className="pdf-pinned-popup-body">
            <div
              className="pdf-popup-translate-result"
              style={{ marginTop: 0 }}
            >
              {pp.tab === "original" ? pp.selectedText : pp.translatedText}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
