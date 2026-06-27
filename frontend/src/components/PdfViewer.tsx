import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  type MouseEvent,
} from "react";
import { Document, Page, pdfjs } from "react-pdf";

import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";

import type {
  AnnotationStore,
  Annotation,
  TextHighlight,
  FreeAnnotation,
  AnnotationRect,
  PdfNote,
} from "../types";
import { fetchAnnotations, saveAnnotations, translateText } from "../api";

// Use the worker file from the public directory.
// In dev mode Vite serves public/ at the root; in production it is
// bundled alongside the built frontend.
pdfjs.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";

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
}

const ANNOTATION_COLORS = [
  "#FFF9C4", // light yellow (default)
  "#C8E6C9", // light green
  "#BBDEFB", // light blue
  "#FFCDD2", // light red
  "#FFE0B2", // light orange
  "#E1BEE7", // light purple
  "#B2EBF2", // light cyan
  "#F8BBD0", // light pink
];

let _idCounter = 0;
function uid(): string {
  _idCounter += 1;
  return `ann_${Date.now()}_${_idCounter}`;
}

function nowISO(): string {
  return new Date().toISOString();
}

/* ================================================================
   Floating popup for creating / editing annotations
   ================================================================ */

interface PopupState {
  mode: "new-highlight" | "new-free" | "edit-highlight";
  pageNumber: number;
  x: number; // viewport x
  y: number; // viewport y
  /** For new-highlight: the rects before normalisation */
  rawRects?: { left: number; top: number; width: number; height: number }[];
  /** The selected text */
  selectedText?: string;
  /** Existing annotation ID (for edit) */
  annotationId?: string;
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
}: Props) {
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1.0);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const [showAnnotations, setShowAnnotations] = useState(true);

  // Search state
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchMatchDataRef = useRef<
    { pageNumber: number; rects: AnnotationRect[] }[]
  >([]);

  // Annotation state
  const [store, setStore] = useState<AnnotationStore>({
    formatVersion: 1,
    annotations: [],
  });
  const [annLoaded, setAnnLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Popup state
  const [popup, setPopup] = useState<PopupState | null>(null);
  const [noteText, setNoteText] = useState("");
  const [freeText, setFreeText] = useState("");
  const [selectedColor, setSelectedColor] = useState(ANNOTATION_COLORS[0]);
  const [translating, setTranslating] = useState(false);
  const [translation, setTranslation] = useState<string | null>(null);
  const [popupTab, setPopupTab] = useState<"original" | "translation">(
    "translation",
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageElRefs = useRef<Map<number, HTMLElement>>(new Map());
  const popupRef = useRef<HTMLDivElement>(null);
  const freeInputRef = useRef<HTMLTextAreaElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const pageInputRef = useRef<HTMLInputElement>(null);
  const lastScrollTopRef = useRef(0);
  const pageSizesRef = useRef<Map<number, { width: number; height: number }>>(
    new Map(),
  );
  const [layoutTick, setLayoutTick] = useState(0);
  const [pinnedPopups, setPinnedPopups] = useState<PinnedPopupData[]>([]);
  const dragState = useRef<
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
  const scrollKey = useMemo(
    () => `pdf-scroll:${paperKey}:${filename}`,
    [paperKey, filename],
  );
  const zoomKey = useMemo(
    () => `pdf-zoom:${paperKey}:${filename}`,
    [paperKey, filename],
  );
  const pinnedKey = useMemo(
    () => `pdf-pinned:${paperKey}:${filename}`,
    [paperKey, filename],
  );

  /* ---- Load annotations ---- */
  useEffect(() => {
    let cancelled = false;
    setAnnLoaded(false);
    setStore({ formatVersion: 1, annotations: [] });

    fetchAnnotations(paperKey, filename).then((data) => {
      if (cancelled) return;
      setStore(data);
      setAnnLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [paperKey, filename]);

  /* ---- Debounced auto-save ---- */
  useEffect(() => {
    if (!dirty || !annLoaded) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveAnnotations(paperKey, filename, store).then((ok) => {
        if (ok) setDirty(false);
      });
    }, 800);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [store, dirty, annLoaded, paperKey, filename]);

  /* ---- Helpers to mutate store ---- */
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

  /**
   * Get the reference element for coordinate mapping.
   * Uses the text layer if available (best match for selection coords),
   * falls back to the page wrapper.
   */
  const getRefEl = useCallback((pageNumber: number): HTMLElement | null => {
    const wrapper = pageRefs.current.get(pageNumber);
    if (!wrapper) return null;
    // Text layer is absolutely positioned inside the page and is the
    // exact coordinate space that selection getClientRects() returns.
    const textLayer = wrapper.querySelector<HTMLElement>(".textLayer");
    if (textLayer) return textLayer;
    // Fallback: use the Page's internal container
    const pageEl = pageElRefs.current.get(pageNumber);
    if (pageEl) return pageEl;
    return wrapper;
  }, []);

  /* ---- Map viewport client rects → page-relative normalised rects ---- */
  const normalizeRects = useCallback(
    (
      raw: { left: number; top: number; width: number; height: number }[],
      pageNumber: number,
    ): AnnotationRect[] => {
      const refEl = getRefEl(pageNumber);
      if (!refEl) return [];
      const rr = refEl.getBoundingClientRect();
      return raw.map((r) => ({
        left: (r.left - rr.left) / rr.width,
        top: (r.top - rr.top) / rr.height,
        width: r.width / rr.width,
        height: r.height / rr.height,
      }));
    },
    [getRefEl],
  );

  const denormalizeRects = useCallback(
    (rects: AnnotationRect[], pageNumber: number) => {
      const size = pageSizesRef.current.get(pageNumber);
      if (!size) return rects;
      return rects.map((r) => ({
        left: r.left * size.width,
        top: r.top * size.height,
        width: r.width * size.width,
        height: r.height * size.height,
      }));
    },
    [],
  );

  const getPageNumberFromEl = useCallback((el: Node | null): number | null => {
    while (el) {
      if (el instanceof HTMLElement) {
        const pn = el.getAttribute("data-page-number");
        if (pn) return Number(pn);
      }
      el = el.parentNode;
    }
    return null;
  }, []);

  /* ---- Handle mouseup → selection detection ---- */
  const handleMouseUp = useCallback(
    (e: MouseEvent) => {
      // Ignore if a non-pinned popup is open
      if (popup) return;

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        return;
      }

      // Determine which page the selection is in
      let pageNumber: number | null = null;
      if (sel.rangeCount > 0) {
        pageNumber = getPageNumberFromEl(sel.getRangeAt(0).startContainer);
      }
      if (!pageNumber) return;

      // Collect client rects from all ranges
      const rawRects: {
        left: number;
        top: number;
        width: number;
        height: number;
      }[] = [];
      for (let i = 0; i < sel.rangeCount; i++) {
        const range = sel.getRangeAt(i);
        const crs = range.getClientRects();
        for (let j = 0; j < crs.length; j++) {
          const cr = crs[j];
          rawRects.push({
            left: cr.left,
            top: cr.top,
            width: cr.width,
            height: cr.height,
          });
        }
      }

      if (rawRects.length === 0) return;

      const selectedText = sel.toString().trim();

      setSelectedColor(ANNOTATION_COLORS[0]);
      setNoteText("");
      setTranslation(null);
      setPopup({
        mode: "new-highlight",
        pageNumber,
        x: e.clientX,
        y: e.clientY,
        rawRects,
        selectedText,
      });
    },
    [popup, getPageNumberFromEl],
  );

  /* ---- Handle double-click → free annotation ---- */
  const handleDoubleClick = useCallback(
    (e: MouseEvent) => {
      if (popup) return;

      const pageNumber = getPageNumberFromEl(e.target as Node);
      if (!pageNumber) return;

      const pageEl = pageRefs.current.get(pageNumber);
      if (!pageEl) return;

      const pr = pageEl.getBoundingClientRect();
      setSelectedColor(ANNOTATION_COLORS[0]);
      setFreeText("");
      setPopup({
        mode: "new-free",
        pageNumber,
        x: e.clientX,
        y: e.clientY,
      });
    },
    [popup, getPageNumberFromEl],
  );

  /* ---- Close popup ---- */
  const closePopup = useCallback(() => {
    setPopup(null);
    setTranslation(null);
    setPopupTab("translation");
    window.getSelection()?.removeAllRanges();
  }, []);

  /* ---- Confirm new highlight ---- */
  const confirmHighlight = useCallback(() => {
    if (!popup || popup.mode !== "new-highlight" || !popup.rawRects) return;
    const rects = normalizeRects(popup.rawRects, popup.pageNumber);
    if (rects.length === 0) return;
    const ann: TextHighlight = {
      id: uid(),
      type: "highlight",
      pageNumber: popup.pageNumber,
      rects,
      text: popup.selectedText || "",
      color: selectedColor,
      note: noteText || undefined,
      created: nowISO(),
      updated: nowISO(),
    };
    addAnnotation(ann);
    closePopup();
  }, [
    popup,
    normalizeRects,
    selectedColor,
    noteText,
    addAnnotation,
    closePopup,
  ]);

  /* ---- Translate selected text ---- */
  const handleTranslate = useCallback(async () => {
    if (!popup || popup.mode !== "new-highlight" || !popup.selectedText) return;
    setTranslating(true);
    try {
      const result = await translateText({ text: popup.selectedText });
      setTranslation(result.translated_text);
    } catch {
      setTranslation("[Translation failed]");
    } finally {
      setTranslating(false);
    }
  }, [popup]);

  /* ---- Create highlight directly with a chosen color (no extra click) ---- */
  const confirmHighlightWithColor = useCallback(
    (color: string | null) => {
      if (!popup || popup.mode !== "new-highlight" || !popup.rawRects) return;
      const rects = normalizeRects(popup.rawRects, popup.pageNumber);
      if (rects.length === 0) return;

      // Check if there's already a highlight at this position
      const existing = store.annotations.find(
        (a) =>
          a.type === "highlight" &&
          a.pageNumber === popup.pageNumber &&
          a.text === popup.selectedText,
      ) as TextHighlight | undefined;

      if (color === null) {
        // Remove highlight
        if (existing) {
          deleteAnnotation(existing.id);
        }
        closePopup();
        return;
      }

      if (existing) {
        // Update existing highlight color
        updateAnnotation(existing.id, { color } as Partial<TextHighlight>);
      } else {
        // Create new highlight
        const ann: TextHighlight = {
          id: uid(),
          type: "highlight",
          pageNumber: popup.pageNumber,
          rects,
          text: popup.selectedText || "",
          color,
          created: nowISO(),
          updated: nowISO(),
        };
        addAnnotation(ann);
      }

      // If translation is available, auto-save as note
      if (translation && onSaveNote) {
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
      normalizeRects,
      store.annotations,
      addAnnotation,
      updateAnnotation,
      deleteAnnotation,
      translation,
      onSaveNote,
      closePopup,
    ],
  );

  /* ---- Confirm new free annotation ---- */
  const confirmFree = useCallback(() => {
    if (!popup || popup.mode !== "new-free" || !freeText.trim()) return;
    const refEl = getRefEl(popup.pageNumber);
    if (!refEl) return;
    const rr = refEl.getBoundingClientRect();
    const ann: FreeAnnotation = {
      id: uid(),
      type: "free",
      pageNumber: popup.pageNumber,
      x: (popup.x - rr.left) / rr.width,
      y: (popup.y - rr.top) / rr.height,
      text: freeText.trim(),
      color: selectedColor,
      created: nowISO(),
      updated: nowISO(),
    };
    addAnnotation(ann);
    closePopup();
  }, [popup, freeText, selectedColor, addAnnotation, closePopup, getRefEl]);

  /* ---- Save edited highlight note ---- */
  const saveNote = useCallback(() => {
    if (!popup || popup.mode !== "edit-highlight" || !popup.annotationId)
      return;
    updateAnnotation(popup.annotationId, {
      note: noteText || undefined,
    } as Partial<TextHighlight>);
    closePopup();
  }, [popup, noteText, updateAnnotation, closePopup]);

  /* ---- Click on highlight to edit ---- */
  const handleHighlightClick = useCallback(
    (ann: TextHighlight, e: MouseEvent) => {
      e.stopPropagation();
      setSelectedColor(ann.color);
      setNoteText(ann.note || "");
      setPopup({
        mode: "edit-highlight",
        pageNumber: ann.pageNumber,
        x: e.clientX,
        y: e.clientY,
        annotationId: ann.id,
        selectedText: ann.text,
      });
    },
    [],
  );

  /* ---- Delete from edit popup ---- */
  const handleDeleteFromPopup = useCallback(() => {
    if (!popup || !popup.annotationId) return;
    deleteAnnotation(popup.annotationId);
    closePopup();
  }, [popup, deleteAnnotation, closePopup]);

  /* ---- Save scroll position on every scroll event (synchronous) ---- */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      lastScrollTopRef.current = el.scrollTop;
      localStorage.setItem(scrollKey, String(el.scrollTop));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
    };
  }, [scrollKey]);

  /* ---- Save on cleanup or when url/scrollKey changes (paper switch) ---- */
  useEffect(() => {
    const key = scrollKey;
    // Save the current scroll position immediately so it's recorded before
    // the component re-renders with a new paper's scrollKey.
    const el = scrollRef.current;
    if (el) {
      lastScrollTopRef.current = el.scrollTop;
      localStorage.setItem(key, String(el.scrollTop));
    }
    return () => {
      localStorage.setItem(key, String(lastScrollTopRef.current));
    };
  }, [url, scrollKey]);

  /* ---- Reset when URL changes ---- */
  useEffect(() => {
    const savedZoom = localStorage.getItem(zoomKey);
    setZoom(savedZoom ? Number(savedZoom) : 1.0);
    setRotation(0);
    setLoading(true);
    setPopup(null);
    setTranslation(null);
    setPopupTab("translation");
  }, [url, zoomKey]);

  /* ---- Restore pinned popups from localStorage ---- */
  useEffect(() => {
    if (!pinnedKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(pinnedKey) || "[]");
      if (Array.isArray(saved) && saved.length > 0) {
        setPinnedPopups(saved);
      }
    } catch {
      // Invalid or missing data
    }
  }, [pinnedKey]);

  /* ---- Track container width ---- */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setContainerWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* ---- Save / restore zoom ---- */
  useEffect(() => {
    localStorage.setItem(zoomKey, String(zoom));
  }, [zoom, zoomKey]);

  /* ---- Keep pageSizesRef in sync after every layout ---- */
  useLayoutEffect(() => {
    let changed = false;
    for (const [pn, wrapper] of pageRefs.current) {
      const canvas = wrapper.querySelector<HTMLElement>("canvas");
      if (canvas) {
        const w = canvas.offsetWidth;
        const h = canvas.offsetHeight;
        const prev = pageSizesRef.current.get(pn);
        if (!prev || prev.width !== w || prev.height !== h) {
          pageSizesRef.current.set(pn, { width: w, height: h });
          changed = true;
        }
      }
    }
    if (changed) setLayoutTick((n) => n + 1);
  });

  /* ---- Restore scroll after pages render ---- */
  useEffect(() => {
    if (loading || numPages === 0) return;

    let stopped = false;
    let timers: ReturnType<typeof setTimeout>[] = [];

    const tryRestore = () => {
      if (stopped) return;
      const el = scrollRef.current;
      if (!el) return;
      const saved = localStorage.getItem(scrollKey);
      if (!saved) return;
      const target = Number(saved);
      if (target <= 0) return;

      // Only set if the container has enough scrollable height
      if (el.scrollHeight > target || el.scrollHeight > el.clientHeight) {
        el.scrollTop = target;
      }
    };

    // Try many times with geometric backoff as pages render
    const delays = [50, 100, 200, 400, 800, 1200, 2000, 3000, 5000];
    delays.forEach((ms) => {
      const t = setTimeout(tryRestore, ms);
      timers.push(t);
    });

    // Watch the inner container for height changes as pages render
    const innerEl = containerRef.current;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(tryRestore, 30);
    });
    if (innerEl) ro.observe(innerEl);

    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
      if (resizeTimer) clearTimeout(resizeTimer);
      ro.disconnect();
    };
  }, [loading, numPages, scrollKey]);

  /* ---- Focus note / free input when popup opens ---- */
  useEffect(() => {
    if (popup?.mode === "edit-highlight" && noteInputRef.current) {
      noteInputRef.current.focus();
    }
    if (popup?.mode === "new-free" && freeInputRef.current) {
      freeInputRef.current.focus();
    }
  }, [popup]);

  /* ---- Search ---- */
  const clearSearchHighlights = useCallback(() => {
    searchMatchDataRef.current = [];
    setMatchCount(0);
    setCurrentMatchIdx(0);
  }, []);

  const performSearch = useCallback(
    (query: string) => {
      // Reset previous data (no DOM modification needed)
      searchMatchDataRef.current = [];

      if (!query.trim()) {
        setMatchCount(0);
        setCurrentMatchIdx(0);
        return;
      }

      const lowerQuery = query.toLowerCase();
      const allData: { pageNumber: number; rects: AnnotationRect[] }[] = [];

      for (const [pageNumber, wrapper] of pageRefs.current) {
        const textLayer = wrapper.querySelector<HTMLElement>(".textLayer");
        if (!textLayer) continue;

        // Collect text nodes and build full page text
        const walker = document.createTreeWalker(
          textLayer,
          NodeFilter.SHOW_TEXT,
          null,
        );
        const textNodes: Text[] = [];
        let n: Text | null;
        while ((n = walker.nextNode() as Text | null)) {
          textNodes.push(n);
        }

        let fullText = "";
        const offsets: { node: Text; start: number }[] = [];
        for (const node of textNodes) {
          offsets.push({ node, start: fullText.length });
          fullText += node.textContent || "";
        }

        // Find all matches in the full page text
        const lowerText = fullText.toLowerCase();
        let searchPos = 0;
        const pageMatches: { startIdx: number; endIdx: number }[] = [];
        while (true) {
          const idx = lowerText.indexOf(lowerQuery, searchPos);
          if (idx === -1) break;
          pageMatches.push({
            startIdx: idx,
            endIdx: idx + query.length,
          });
          searchPos = idx + query.length;
        }

        if (pageMatches.length === 0) continue;

        // Reference element for normalising rects (the text layer itself)
        const refEl = getRefEl(pageNumber);
        if (!refEl) continue;
        const refRect = refEl.getBoundingClientRect();

        // Build rects for each match.  Process backwards so the Range
        // setStart/setEnd always receive nodes whose text content has not
        // been truncated by surroundContents from a later match.
        const pageResults: {
          pageNumber: number;
          rects: AnnotationRect[];
        }[] = [];

        for (let r = pageMatches.length - 1; r >= 0; r--) {
          const { startIdx, endIdx } = pageMatches[r];

          // Resolve start node & offset
          let startNode: Text | null = null;
          let startOffset = 0;
          for (const entry of offsets) {
            const end = entry.start + (entry.node.textContent?.length || 0);
            if (entry.start <= startIdx && end > startIdx) {
              startNode = entry.node;
              startOffset = startIdx - entry.start;
              break;
            }
          }
          if (!startNode) continue;

          // Resolve end node & offset
          let endNode: Text | null = null;
          let endOffset = 0;
          for (const entry of offsets) {
            const end = entry.start + (entry.node.textContent?.length || 0);
            if (entry.start <= endIdx && end >= endIdx) {
              endNode = entry.node;
              endOffset = endIdx - entry.start;
              break;
            }
          }
          if (!endNode) continue;

          const range = document.createRange();
          range.setStart(startNode, startOffset);
          range.setEnd(endNode, endOffset);

          // Get client rects and normalise relative to the text layer
          const crs = range.getClientRects();
          const rects: AnnotationRect[] = [];
          for (let i = 0; i < crs.length; i++) {
            const cr = crs[i];
            rects.push({
              left: (cr.left - refRect.left) / refRect.width,
              top: (cr.top - refRect.top) / refRect.height,
              width: cr.width / refRect.width,
              height: cr.height / refRect.height,
            });
          }

          pageResults.push({ pageNumber, rects });
        }

        pageResults.reverse();
        allData.push(...pageResults);
      }

      searchMatchDataRef.current = allData;
      setMatchCount(allData.length);

      if (allData.length > 0) {
        setCurrentMatchIdx(0);
        scrollToMatchPage(allData[0].pageNumber);
      } else {
        setCurrentMatchIdx(0);
      }
    },
    [getRefEl],
  );

  const scrollToMatchPage = useCallback((pageNumber: number) => {
    const wrapper = pageRefs.current.get(pageNumber);
    if (wrapper) {
      wrapper.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const goToMatch = useCallback(
    (idx: number) => {
      const data = searchMatchDataRef.current;
      if (data.length === 0) return;
      const clamped = Math.max(0, Math.min(idx, data.length - 1));
      setCurrentMatchIdx(clamped);
      scrollToMatchPage(data[clamped].pageNumber);
    },
    [scrollToMatchPage],
  );

  const nextMatch = useCallback(() => {
    goToMatch(currentMatchIdx + 1);
  }, [currentMatchIdx, goToMatch]);

  const prevMatch = useCallback(() => {
    goToMatch(currentMatchIdx - 1);
  }, [currentMatchIdx, goToMatch]);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) {
          prevMatch();
        } else {
          nextMatch();
        }
      }
      if (e.key === "Escape") {
        setSearchQuery("");
        setShowSearch(false);
        clearSearchHighlights();
      }
    },
    [nextMatch, prevMatch, clearSearchHighlights],
  );

  /* ---- Keyboard shortcuts ---- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setShowSearch((v) => !v);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  /* ---- Focus search input when opened ---- */
  useEffect(() => {
    if (showSearch) {
      // Small delay to let the DOM render the search bar
      requestAnimationFrame(() => searchInputRef.current?.focus());
    } else {
      clearSearchHighlights();
    }
  }, [showSearch, clearSearchHighlights]);

  /* ---- Re-run search when query or layout changes ---- */
  useEffect(() => {
    performSearch(searchQuery);
  }, [searchQuery, performSearch, numPages, layoutTick, zoom]);

  /* ---- Keyboard handlers ---- */
  const handlePopupKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        closePopup();
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        if (popup?.mode === "new-highlight") confirmHighlight();
        if (popup?.mode === "new-free") confirmFree();
        if (popup?.mode === "edit-highlight") saveNote();
      }
    },
    [closePopup, confirmHighlight, confirmFree, saveNote, popup],
  );

  /* ---- Page navigation ---- */
  const goToPage = useCallback(
    (page: number) => {
      const target = Math.max(1, Math.min(page, numPages));
      if (target < 1 || target > numPages) return;
      setCurrentPage(target);
      setPageInput(String(target));
      const pageEl = pageRefs.current.get(target);
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [numPages],
  );

  const nextPage = useCallback(() => {
    goToPage(currentPage + 1);
  }, [currentPage, goToPage]);

  const prevPage = useCallback(() => {
    goToPage(currentPage - 1);
  }, [currentPage, goToPage]);

  const handlePageInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        const p = parseInt(pageInput, 10);
        if (!isNaN(p)) goToPage(p);
        pageInputRef.current?.blur();
      }
    },
    [pageInput, goToPage],
  );

  /* ---- Track visible page while scrolling ---- */
  useEffect(() => {
    if (numPages === 0) return;
    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const pn = el.getAttribute("data-page-number");
          if (pn) ratios.set(Number(pn), entry.intersectionRatio);
        }
        let bestPage = currentPage;
        let bestRatio = 0;
        for (const [page, ratio] of ratios) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = page;
          }
        }
        if (bestRatio > 0) {
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
        }
      },
      { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
    );
    // Observe all page wrappers
    for (const [pn, el] of pageRefs.current) {
      observer.observe(el);
    }
    // Also observe new wrappers as they appear via MutationObserver
    const scrollEl = scrollRef.current;
    if (!scrollEl) return () => observer.disconnect();
    const mo = new MutationObserver(() => {
      for (const [pn, el] of pageRefs.current) {
        if (!ratios.has(pn)) observer.observe(el);
      }
    });
    mo.observe(scrollEl, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      mo.disconnect();
    };
  }, [numPages, currentPage]);

  /* ---- Reset page when URL changes ---- */
  useEffect(() => {
    setCurrentPage(1);
    setPageInput("1");
  }, [url]);

  /* ---- Jump to page and select text (from external note click) ---- */
  useEffect(() => {
    if (!selectTarget) return;
    goToPage(selectTarget.pageNumber);
    const timer = setTimeout(() => {
      selectTextOnPage(selectTarget.pageNumber, selectTarget.text);
    }, 400);
    return () => clearTimeout(timer);
  }, [selectTarget, goToPage]);

  /* ---- Drag pinned popups ---- */
  useEffect(() => {
    const handleMouseMove = (e: globalThis.MouseEvent) => {
      for (const id of Object.keys(dragState.current)) {
        const d = dragState.current[id];
        if (!d || !d.dragging) continue;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        setPinnedPopups((prev) =>
          prev.map((p) =>
            p.id === id ? { ...p, x: d.startLeft + dx, y: d.startTop + dy } : p,
          ),
        );
      }
    };

    const handleMouseUp = () => {
      for (const id of Object.keys(dragState.current)) {
        dragState.current[id].dragging = false;
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, []);

  const handlePinnedDragStart = useCallback(
    (id: string) => (e: React.MouseEvent) => {
      const popup = pinnedPopups.find((p) => p.id === id);
      if (!popup) return;
      dragState.current[id] = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startLeft: popup.x,
        startTop: popup.y,
      };
      e.preventDefault();
    },
    [pinnedPopups],
  );

  const togglePin = useCallback(() => {
    if (!popup || !translation) return;
    // Check if this popup is already pinned (by matching selectedText + pageNumber)
    const alreadyPinned = pinnedPopups.find(
      (p) =>
        p.pageNumber === popup.pageNumber &&
        p.selectedText === popup.selectedText,
    );
    if (alreadyPinned) {
      // Unpin this one
      setPinnedPopups((prev) => prev.filter((p) => p.id !== alreadyPinned.id));
      setPopup(null);
      setTranslation(null);
      setPopupTab("translation");
      // Update localStorage
      const rest = pinnedPopups.filter((p) => p.id !== alreadyPinned.id);
      localStorage.setItem(pinnedKey, JSON.stringify(rest));
      return;
    }
    // Pin: move current popup to pinnedPopups
    const el = popupRef.current;
    const rect = el?.getBoundingClientRect();
    const newPinned: PinnedPopupData = {
      id: `pin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      pageNumber: popup.pageNumber,
      selectedText: popup.selectedText || "",
      translatedText: translation,
      x: rect ? rect.left : popup.x + 20,
      y: rect ? rect.top : popup.y,
      tab: popupTab,
    };
    setPinnedPopups((prev) => {
      const next = [...prev, newPinned];
      localStorage.setItem(pinnedKey, JSON.stringify(next));
      return next;
    });
    setPopup(null);
    setTranslation(null);
    setPopupTab("translation");
  }, [popup, translation, popupTab, pinnedPopups, pinnedKey]);

  /* ---- Select text on a page by content ---- */
  const selectTextOnPage = useCallback((pageNumber: number, text: string) => {
    const pageEl = pageRefs.current.get(pageNumber);
    if (!pageEl) return;
    const textLayer = pageEl.querySelector<HTMLElement>(".textLayer");
    if (!textLayer) return;

    // Collect all text nodes and build full text
    const walker = document.createTreeWalker(
      textLayer,
      NodeFilter.SHOW_TEXT,
      null,
    );
    const textNodes: Node[] = [];
    let node = walker.nextNode();
    while (node) {
      textNodes.push(node);
      node = walker.nextNode();
    }

    let fullText = "";
    const offsets: { node: Node; start: number }[] = [];
    for (const n of textNodes) {
      offsets.push({ node: n, start: fullText.length });
      fullText += n.textContent || "";
    }

    const idx = fullText.indexOf(text);
    if (idx === -1) return;

    // Find start node
    let startNode: Node | null = null;
    let startOffset = 0;
    for (const entry of offsets) {
      const end = entry.start + (entry.node.textContent?.length || 0);
      if (entry.start <= idx && end > idx) {
        startNode = entry.node;
        startOffset = idx - entry.start;
        break;
      }
    }
    if (!startNode) return;

    // Find end node
    const endIdx = idx + text.length;
    let endNode: Node | null = null;
    let endOffset = 0;
    for (const entry of offsets) {
      const end = entry.start + (entry.node.textContent?.length || 0);
      if (entry.start <= endIdx && end >= endIdx) {
        endNode = entry.node;
        endOffset = endIdx - entry.start;
        break;
      }
    }
    if (!endNode) return;

    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);

    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    // Scroll the selected text into view
    const textEl =
      startNode.nodeType === Node.TEXT_NODE
        ? startNode.parentElement
        : (startNode as Element);
    textEl?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  /* ---- Zoom / Rotate ---- */
  const zoomIn = () => setZoom((z) => Math.min(z + 0.25, 4.0));
  const zoomOut = () => setZoom((z) => Math.max(z - 0.25, 0.25));
  const zoomFit = () => setZoom(1.0);
  const rotateLeft = () => setRotation((r) => (r - 90) % 360);
  const rotateRight = () => setRotation((r) => (r + 90) % 360);

  /* ---- Derived: page numbers & annotations per page ---- */
  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);
  const pageWidth =
    containerWidth > 0 ? Math.round(containerWidth * zoom) : undefined;

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const ann of store.annotations) {
      const list = map.get(ann.pageNumber) || [];
      list.push(ann);
      map.set(ann.pageNumber, list);
    }
    return map;
  }, [store.annotations]);

  /* ---- Render highlight overlays for a given page ---- */
  const renderHighlightOverlays = useCallback(
    (pageNum: number) => {
      const anns = annotationsByPage.get(pageNum) || [];
      const highlights = anns.filter(
        (a): a is TextHighlight => a.type === "highlight",
      );
      if (highlights.length === 0) return null;

      return highlights.map((h) => {
        const pixelRects = denormalizeRects(h.rects, pageNum);
        return (
          <div
            key={h.id}
            className="pdf-highlight-group"
            style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
          >
            {pixelRects.map((r, i) => (
              <div
                key={i}
                className="pdf-highlight-overlay"
                data-annotation-id={h.id}
                onClick={(e) => handleHighlightClick(h, e)}
                style={{
                  position: "absolute",
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  backgroundColor: h.color,
                  opacity: 0.35,
                  pointerEvents: "auto",
                  cursor: "pointer",
                  borderRadius: "1px",
                  mixBlendMode: "multiply",
                }}
                title={h.note ? `${h.text.slice(0, 80)} — ${h.note}` : h.text}
              />
            ))}
          </div>
        );
      });
    },
    [annotationsByPage, denormalizeRects, handleHighlightClick, layoutTick],
  );

  /* ---- Render free annotation markers for a given page ---- */
  const renderFreeAnnotations = useCallback(
    (pageNum: number) => {
      const anns = annotationsByPage.get(pageNum) || [];
      const frees = anns.filter((a): a is FreeAnnotation => a.type === "free");
      if (frees.length === 0) return null;

      const size = pageSizesRef.current.get(pageNum);
      if (!size) return null;

      return frees.map((f) => (
        <div
          key={f.id}
          className="pdf-free-annotation"
          style={{
            position: "absolute",
            left: `${f.x * 100}%`,
            top: `${f.y * 100}%`,
            transform: "translate(-50%, -100%)",
            pointerEvents: "auto",
            cursor: "pointer",
            zIndex: 10,
          }}
          title={f.text}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedColor(f.color);
            setNoteText(f.text);
            setPopup({
              mode: "edit-highlight",
              pageNumber: f.pageNumber,
              x: e.clientX,
              y: e.clientY,
              annotationId: f.id,
              selectedText: f.text,
            });
          }}
        >
          <div className="pdf-free-marker" style={{ backgroundColor: f.color }}>
            <svg width="16" height="16" viewBox="0 0 16 16">
              <circle cx="8" cy="8" r="6" fill={f.color} opacity="0.8" />
            </svg>
          </div>
          <div
            className="pdf-free-label"
            style={{
              borderLeftColor: f.color,
            }}
          >
            {f.text}
          </div>
        </div>
      ));
    },
    [annotationsByPage, getRefEl, setPopup],
  );

  /* ================================================================
     Render
     ================================================================ */
  return (
    <div className="pdf-viewer">
      {/* Toolbar */}
      <div className="pdf-toolbar">
        <span className="pdf-filename" title={filename}>
          {filename}
        </span>
        <div className="pdf-search-toggle">
          <button
            className={`btn btn-small ${showSearch ? "btn-active" : ""}`}
            onClick={() =>
              setShowSearch((v) => {
                if (!v) {
                  setTimeout(() => searchInputRef.current?.focus(), 0);
                } else {
                  setSearchQuery("");
                  clearSearchHighlights();
                }
                return !v;
              })
            }
            title="Find in PDF (Ctrl+F)"
          >
            🔍
          </button>
        </div>
        {showSearch && (
          <div className="pdf-search-bar">
            <input
              ref={searchInputRef}
              className="pdf-search-input"
              type="text"
              placeholder="Find in PDF…"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentMatchIdx(0);
              }}
              onKeyDown={handleSearchKeyDown}
            />
            <span className="pdf-search-count">
              {matchCount > 0
                ? `${currentMatchIdx + 1} / ${matchCount}`
                : searchQuery.trim()
                  ? "0 / 0"
                  : ""}
            </span>
            <button
              className="btn btn-small"
              onClick={prevMatch}
              disabled={matchCount === 0}
              title="Previous match (Shift+Enter)"
            >
              ▲
            </button>
            <button
              className="btn btn-small"
              onClick={nextMatch}
              disabled={matchCount === 0}
              title="Next match (Enter)"
            >
              ▼
            </button>
            <button
              className="btn btn-small"
              onClick={() => {
                setSearchQuery("");
                setShowSearch(false);
                clearSearchHighlights();
              }}
              title="Close search (Esc)"
            >
              ✕
            </button>
          </div>
        )}
        <div className="pdf-nav">
          <button
            className="btn btn-small"
            onClick={prevPage}
            disabled={loading || currentPage <= 1}
            title="Previous page"
          >
            ◀
          </button>
          <span className="pdf-nav-input">
            <input
              ref={pageInputRef}
              className="pdf-page-input"
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={handlePageInputKeyDown}
              disabled={loading}
            />
            <span className="pdf-nav-sep">/ {loading ? "..." : numPages}</span>
          </span>
          <button
            className="btn btn-small"
            onClick={nextPage}
            disabled={loading || currentPage >= numPages}
            title="Next page"
          >
            ▶
          </button>
        </div>
        <div className="pdf-pages-info">
          {annLoaded && store.annotations.length > 0 && (
            <span className="pdf-ann-count">
              {store.annotations.length} annotation
              {store.annotations.length !== 1 ? "s" : ""}
            </span>
          )}
        </div>
        <div className="pdf-annotation-toggle">
          <button
            className={`btn btn-small ${showAnnotations ? "btn-active" : ""}`}
            onClick={() => setShowAnnotations((v) => !v)}
            title={showAnnotations ? "Hide annotations" : "Show annotations"}
          >
            {showAnnotations ? "Annot ON" : "Annot OFF"}
          </button>
        </div>
        <div className="pdf-zoom">
          <button className="btn btn-small" onClick={zoomOut} title="Zoom out">
            −
          </button>
          <span className="pdf-zoom-label">
            {containerWidth > 0 ? `${Math.round(zoom * 100)}%` : "..."}
          </span>
          <button className="btn btn-small" onClick={zoomIn} title="Zoom in">
            +
          </button>
          <button
            className="btn btn-small"
            onClick={zoomFit}
            title="Fit to width"
          >
            Fit
          </button>
        </div>
        <div className="pdf-rotate">
          <button
            className="btn btn-small"
            onClick={rotateLeft}
            title="Rotate left"
          >
            ↺
          </button>
          <button
            className="btn btn-small"
            onClick={rotateRight}
            title="Rotate right"
          >
            ↻
          </button>
          {rotation !== 0 && (
            <button
              className="btn btn-small"
              onClick={() => setRotation(0)}
              title="Reset rotation"
            >
              0°
            </button>
          )}
        </div>
      </div>

      {/* Scrollable canvas area */}
      <div
        className="pdf-canvas-area"
        ref={scrollRef}
        onMouseUp={handleMouseUp}
        onDoubleClick={handleDoubleClick}
      >
        <div className="pdf-canvas-inner" ref={containerRef}>
          <Document
            file={url}
            onLoadSuccess={({ numPages: total }) => {
              setNumPages(total);
              setLoading(false);
            }}
            onLoadError={() => setLoading(false)}
            loading={<div className="pdf-loading">Loading PDF...</div>}
            error={<div className="pdf-error">Failed to load PDF.</div>}
          >
            {pageNumbers.map((pageNum) => (
              <div
                key={pageNum}
                className="pdf-page-wrapper"
                data-page-number={pageNum}
                ref={(el) => {
                  if (el) pageRefs.current.set(pageNum, el);
                  else pageRefs.current.delete(pageNum);
                }}
                style={{ transform: `rotate(${rotation}deg)` }}
              >
                <Page
                  pageNumber={pageNum}
                  width={pageWidth}
                  renderTextLayer={true}
                  renderAnnotationLayer={false}
                />
                {/* Annotation overlays */}
                {showAnnotations && (
                  <div className="pdf-annotation-layer">
                    {renderHighlightOverlays(pageNum)}
                    {renderFreeAnnotations(pageNum)}
                  </div>
                )}
              </div>
            ))}
          </Document>
        </div>
      </div>

      {/* Floating popup for creating / editing annotations */}
      {popup && (
        <div
          className="pdf-popup-overlay"
          onClick={closePopup}
          onKeyDown={handlePopupKeyDown}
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
                    } else {
                      setSelectedColor(c);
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
                  ref={freeInputRef}
                  className="pdf-popup-textarea"
                  placeholder="Type annotation text..."
                  value={freeText}
                  onChange={(e) => setFreeText(e.target.value)}
                  rows={3}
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
                    "{popup.selectedText.slice(0, 120)}
                    {popup.selectedText.length > 120 ? "..." : ""}"
                  </div>
                )}
                <textarea
                  ref={noteInputRef}
                  className="pdf-popup-textarea"
                  placeholder="Edit note..."
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  rows={2}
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
