import { useState, useRef, useEffect, useCallback } from "react";
import { renderMarkdown } from "../markdown";
import type { Paper } from "../types";
import type { AuthorName } from "../types";
import { paperAuthors, formatAuthorsDisplay } from "../authorNames";
import AuthorEditor from "./AuthorEditor";
import {
  fetchFileUrl,
  downloadPdf,
  saveDownloadCookies,
  reorderFiles,
  uploadFile,
  updateFileMeta,
  deleteFile,
  fetchLabels,
  createLabel,
  addPaperLabel,
  removePaperLabel,
  setStar,
  removeStar,
  fetchConfig,
  fetchNotes,
  saveNotes,
  updatePaper,
  savePdfNote,
  deletePdfNote,
  updatePdfNote,
  fetchAiData,
} from "../api";
import PaperAbstract from "./PaperAbstract";
import TranslatableTitle from "./TranslatableTitle";
import type { DownloadResult } from "../api";
import { UploadConflictError } from "../api";
import type { LabelInfo, FileInfo, PdfNote } from "../types";
import { labelColorClass } from "../labelColors";
import { hasFailedOp, labelsAfterOps } from "../labelOps";
import { getStarDef, nextStarColor, starChar } from "../starColors";
import { useFileUrl } from "../useFileUrl";
import AiPanel from "./AiPanel";
import CitationPanel from "./CitationPanel";
import PdfViewer from "./PdfViewer";
import { isTextFile, TextViewer } from "./TextViewer";
import Tabs from "./Tabs";
import ResizableHandle from "./ResizableHandle";

function md(text: string | null | undefined): { __html: string } {
  return { __html: renderMarkdown(text) };
}

function getBodyFile(atts?: FileInfo[]): FileInfo | undefined {
  if (!atts) return undefined;
  // Files are already sorted by sort_order from the API.
  // The first PDF in the sorted list is the default body.
  return atts.find((a) => a.name.toLowerCase().endsWith(".pdf"));
}

function getFileType(name: string): "pdf" | "image" | "text" | "other" {
  if (name.toLowerCase().endsWith(".pdf")) return "pdf";
  if (name.match(/\.(png|jpg|jpeg|gif|webp|bmp|tiff?)$/i)) return "image";
  if (isTextFile(name)) return "text";
  return "other";
}

interface Props {
  paper: Paper | null;
  view: "library" | "trash";
  /** False when this paper tab is mounted but hidden behind another tab. */
  active?: boolean;
  onTrash?: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
  onRefresh: () => void;
  onStarChange?: (key: string, star: string | null) => void;
  /** Called when a metadata edit re-keys the paper (old key → new key). */
  onPaperKeyChange?: (oldKey: string, newKey: string, paper?: Paper) => void;
  onClose?: () => void;
  /** Open a related paper (from the citation panel) in the library. */
  onOpenPaper?: (key: string) => void;
  sidebarWidth?: number;
  onSidebarResize?: (delta: number) => void;
  onSidebarToggle?: () => void;
  initialSidebarTab?: string;
}

export default function PaperDetail({
  paper,
  view,
  active,
  onTrash,
  onRestore,
  onDeleteForever,
  onRefresh,
  onStarChange,
  onPaperKeyChange,
  onClose,
  onOpenPaper,
  sidebarWidth = 380,
  onSidebarResize,
  onSidebarToggle,
  initialSidebarTab,
}: Props) {
  const [dlState, setDlState] = useState<DownloadResult | null>(null);
  const [dlLoading, setDlLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [polling, setPolling] = useState(false);
  const [allLabels, setAllLabels] = useState<LabelInfo[]>([]);
  const [showLabelPopover, setShowLabelPopover] = useState(false);
  const [pendingLabels, setPendingLabels] = useState<string[]>([]);
  const [newLabelName, setNewLabelName] = useState("");
  const [showPdfPath, setShowPdfPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ---- Attachment upload dialog ---- */
  const [showUploadDialog, setShowUploadDialog] = useState(false);
  const [pendingUploadFiles, setPendingUploadFiles] = useState<File[]>([]);
  const [uploadDisplayNames, setUploadDisplayNames] = useState<
    Record<string, string>
  >({});
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadResults, setUploadResults] = useState<
    {
      name: string;
      status: "pending" | "ok" | "duplicate" | "error";
      message?: string;
    }[]
  >([]);

  /* ---- File editing ---- */
  const [editingAttName, setEditingAttName] = useState<string | null>(null);
  const [editingDisplayName, setEditingDisplayName] = useState("");
  const [editingDescription, setEditingDescription] = useState("");
  const [confirmDeleteAtt, setConfirmDeleteAtt] = useState<string | null>(null);

  /* ---- Notes state ---- */
  const [notesContent, setNotesContent] = useState("");
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesError, setNotesError] = useState("");
  const notesLoadedRef = useRef(false);
  const notesRef = useRef({
    key: paper?.key,
    content: notesContent,
    dirty: notesDirty,
  });
  notesRef.current = { key: paper?.key, content: notesContent, dirty: notesDirty };
  const [notesPreview, setNotesPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const labelPopoverRef = useRef<HTMLDivElement>(null);
  const pathCodeRef = useRef<HTMLElement>(null);
  const lastStarClickRef = useRef<Record<string, number>>({});
  const [activeLeftFile, setActiveLeftFile] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState("info");
  const [editFields, setEditFields] = useState<Record<string, string>>({});
  const [editAuthors, setEditAuthors] = useState<AuthorName[]>([]);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [infoEditing, setInfoEditing] = useState(false);
  const [pdfNotes, setPdfNotes] = useState<PdfNote[]>([]);
  const [selectTarget, setSelectTarget] = useState<{
    pageNumber: number;
    text: string;
  } | null>(null);
  const [editingPdfNoteId, setEditingPdfNoteId] = useState<string | null>(null);
  const [editingPdfNoteText, setEditingPdfNoteText] = useState("");

  /* ---- Translation data for info tab ---- */
  const [transData, setTransData] = useState<{
    title: string;
    abstract: string;
  } | null>(null);

  // Load cached translation from ai-data.json directly, so it works even
  // when allPapers hasn't been refreshed after an inline/batch translation.
  useEffect(() => {
    setTransData(null);
    if (paper) {
      fetchAiData(paper.key)
        .then((data) => {
          const t = data.translate as
            { result: { title: string; abstract: string } } | undefined;
          if (t?.result) {
            setTransData(t.result);
          }
        })
        .catch(() => {});
    }
  }, [paper?.key]);

  // Reset the edit form to the paper's current field values.
  const populateEditFields = useCallback(
    (rec: Paper) => {
      const fields: Record<string, string> = {};
      const keyNames = [
        "title",
        "year",
        "journal",
        "doi",
        "url",
        "volume",
        "number",
        "pages",
        "publisher",
        "abstract",
      ];
      for (const k of keyNames) {
        const v = (rec as any)[k];
        if (v) fields[k] = String(v);
      }
      setEditFields(fields);
      setEditAuthors(paperAuthors(rec));
      setEditError("");
    },
    [],
  );

  // Populate the edit form when the paper changes.  Deliberately NOT tied to
  // sidebarTab: switching tabs must not discard an unsaved draft.
  useEffect(() => {
    if (paper) {
      populateEditFields(paper);
    }
  }, [paper?.key, populateEditFields]);

  // Reset state when paper changes
  useEffect(() => {
    setSidebarTab(initialSidebarTab || "abstract");
    const bf = getBodyFile(paper?.files);
    setActiveLeftFile(bf?.name ?? null);
  }, [paper?.key, initialSidebarTab]);

  // Listen for the focus-notes custom event (dispatched by App keyboard shortcut)
  useEffect(() => {
    const handler = () => {
      setSidebarTab("notes");
    };
    window.addEventListener("focus-notes", handler);
    return () => window.removeEventListener("focus-notes", handler);
  }, []);

  // Load available labels and init pending state when popover opens
  useEffect(() => {
    if (showLabelPopover && paper && view === "library") {
      fetchLabels()
        .then(setAllLabels)
        .catch(() => {});
      setPendingLabels([...(paper?.labels ?? [])]);
      setNewLabelName("");
    }
  }, [showLabelPopover, paper?.key, view]);

  // Auto-select path text when dialog opens
  useEffect(() => {
    if (showPdfPath && pathCodeRef.current) {
      const range = document.createRange();
      range.selectNodeContents(pathCodeRef.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }, [showPdfPath]);

  // Close popover on outside click (acts as cancel)
  useEffect(() => {
    if (!showLabelPopover) return;
    const handleClick = (e: MouseEvent) => {
      if (
        labelPopoverRef.current &&
        !labelPopoverRef.current.contains(e.target as Node)
      ) {
        handleClosePopover();
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showLabelPopover]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      if (popupRef.current && !popupRef.current.closed)
        popupRef.current.close();
    };
  }, []);

  // Reset download & translation state when switching papers
  useEffect(() => {
    setDlState(null);
    setDlLoading(false);
    setPolling(false);
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (popupRef.current && !popupRef.current.closed) {
      popupRef.current.close();
    }
    popupRef.current = null;
  }, [paper?.key]);

  /* ---- label popover: pending-changes model ---- */

  const handleClosePopover = useCallback(() => {
    setShowLabelPopover(false);
    setNewLabelName("");
    setPendingLabels([]);
  }, []);

  const handleTogglePending = useCallback((label: string) => {
    setPendingLabels((prev) =>
      prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label],
    );
  }, []);

  const handleCreateAndAddPending = useCallback(async () => {
    const name = newLabelName.trim();
    if (!name) return;
    setPendingLabels((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setNewLabelName("");
    try {
      await createLabel(name);
      const updated = await fetchLabels();
      setAllLabels(updated);
    } catch {
      setPendingLabels((prev) => prev.filter((l) => l !== name));
    }
  }, [newLabelName]);

  /* ---- show in folder ---- */
  const handleShowFile = useCallback(
    async (filename: string) => {
      if (!paper) return;
      try {
        const config = await fetchConfig();
        const electronAPI = (window as any).electronAPI;
        if (electronAPI?.isElectron) {
          const filePath = `${config.localDataDir}/papers/${paper.key}/files/${filename}`;
          electronAPI.showItemInFolder(filePath);
          return;
        }
        if (!config.localDataDirHost) return;
        const filePath = `${config.localDataDirHost}/papers/${paper.key}/files/${filename}`;
        setShowPdfPath(filePath);
        navigator.clipboard
          .writeText(filePath)
          .then(() => {
            setCopied(true);
            if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = setTimeout(() => setCopied(false), 3000);
          })
          .catch(() => {});
      } catch (e: unknown) {
        console.error("Failed to get file path:", e);
      }
    },
    [paper?.key],
  );

  /* ---- copy path ---- */
  const handleCopyPath = useCallback(() => {
    if (!showPdfPath) return;
    navigator.clipboard
      .writeText(showPdfPath)
      .then(() => {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopied(false), 3000);
      })
      .catch(() => {});
  }, [showPdfPath]);

  /* ---- upload dialog ---- */
  const handleOpenUploadDialog = () => {
    // Trigger the hidden file input; after the user picks files,
    // the onChange handler will open the dialog with the files populated.
    setPendingUploadFiles([]);
    setUploadResults([]);
    fileInputRef.current?.click();
  };

  const handleUploadFileSubmit = async () => {
    if (pendingUploadFiles.length === 0) return;
    setUploading(true);

    const results: {
      name: string;
      status: "pending" | "ok" | "duplicate" | "error";
      message?: string;
    }[] = pendingUploadFiles.map((f) => ({ name: f.name, status: "pending" }));
    setUploadResults(results);

    let lastPdfName: string | null = null;

    for (let i = 0; i < pendingUploadFiles.length; i++) {
      const file = pendingUploadFiles[i];
      const displayName = uploadDisplayNames[file.name] || file.name;
      try {
        const result = await uploadFile(
          paper!.key,
          file,
          displayName,
          uploadDescription || undefined,
        );
        results[i] = {
          name: result.name,
          status: "ok",
          message: result.was_renamed
            ? `Renamed to '${result.name}'`
            : undefined,
        };
        if (result.name.toLowerCase().endsWith(".pdf")) {
          lastPdfName = result.name;
        }
      } catch (err: unknown) {
        if (err instanceof UploadConflictError) {
          results[i] = {
            name: file.name,
            status: "duplicate",
            message: `Duplicate of '${err.existing_file}'`,
          };
        } else {
          results[i] = {
            name: file.name,
            status: "error",
            message: err instanceof Error ? err.message : "Unknown error",
          };
        }
      }
      setUploadResults([...results]);
    }

    onRefresh();
    setDlState(null);

    // If any succeeded and was a PDF, show it
    if (lastPdfName) {
      setActiveLeftFile(lastPdfName);
    }

    const hasErrors = results.some((r) => r.status !== "ok");
    if (!hasErrors) {
      // All succeeded — close the dialog
      setShowUploadDialog(false);
      setPendingUploadFiles([]);
      setUploadDisplayNames({});
      setUploadDescription("");
      setUploadResults([]);
    }
    setUploading(false);
  };

  /* ---- file editing ---- */
  const handleStartEditName = (att: FileInfo) => {
    setEditingAttName(att.name);
    setEditingDisplayName(att.display_name || att.name);
    setEditingDescription(att.description || "");
  };

  const handleSaveEditName = async () => {
    if (!editingAttName || !paper) return;
    const name = editingDisplayName.trim() || editingAttName;
    try {
      await updateFileMeta(paper.key, editingAttName, {
        display_name: name,
        description: editingDescription || undefined,
      });
      onRefresh();
    } catch (err: unknown) {
      console.error("Failed to update file metadata:", err);
    }
    setEditingAttName(null);
  };

  const handleCancelEditName = () => {
    setEditingAttName(null);
  };

  /** Reorder files on the server, then wait for the parent to refresh. */
  const syncFileOrder = async (names: string[]) => {
    if (!paper) return;
    try {
      await reorderFiles(paper.key, names);
      // Wait for the parent to reload paper data so props update
      await Promise.resolve(onRefresh());
    } catch (err: unknown) {
      console.error("Failed to reorder files:", err);
    }
  };

  const handleMoveFile = async (index: number, direction: 1 | -1) => {
    if (!paper) return;
    const names = paper.files.map((a) => a.name);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= names.length) return;
    [names[index], names[targetIndex]] = [names[targetIndex], names[index]];
    await syncFileOrder(names);
  };

  const handleSetDefault = async (filename: string) => {
    if (!paper) return;
    const names = paper.files.map((a) => a.name);
    const idx = names.indexOf(filename);
    if (idx <= 0) return;
    names.splice(idx, 1);
    names.unshift(filename);
    await syncFileOrder(names);
  };

  const handleDeleteFile = async (filename: string) => {
    if (!paper) return;
    try {
      await deleteFile(paper.key, filename);
      onRefresh();
      setConfirmDeleteAtt(null);
    } catch (err: unknown) {
      console.error("Failed to delete file:", err);
    }
  };

  // Apply all pending label changes at once
  const handleApplyLabels = useCallback(async () => {
    if (!paper) return;
    const currentLabels = paper.labels ?? [];
    const toAdd = pendingLabels.filter((l) => !currentLabels.includes(l));
    const toRemove = currentLabels.filter((l) => !pendingLabels.includes(l));

    const ops = [
      ...toAdd.map((l) => addPaperLabel(paper.key, l)),
      ...toRemove.map((l) => removePaperLabel(paper.key, l)),
    ];
    const results = await Promise.allSettled(ops);
    const fulfilled = results.map((result) => result.status === "fulfilled");
    setPendingLabels(labelsAfterOps(currentLabels, toAdd, toRemove, fulfilled));
    if (hasFailedOp(fulfilled)) {
      console.warn("Some label changes failed; showing the saved state.");
    }
    // Refresh even after a partial failure so badges and counts match disk.
    onRefresh();
    handleClosePopover();
  }, [paper, pendingLabels, onRefresh, handleClosePopover]);

  /* ---- Notes load ---- */
  useEffect(() => {
    if (!paper) return;
    let cancelled = false;
    setNotesLoading(true);
    setNotesError("");
    notesLoadedRef.current = false;
    fetchNotes(paper.key)
      .then((content) => {
        if (cancelled) return;
        setNotesContent(content);
        setNotesDirty(false);
        notesLoadedRef.current = true;
      })
      .catch(() => {
        if (cancelled) return;
        // Editing a note that failed to load would overwrite the real file.
        setNotesError("Failed to load notes; editing is disabled.");
      })
      .finally(() => {
        if (!cancelled) setNotesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [paper?.key]);

  // Flush an unsaved notes draft when the tab is closed. The editor saves
  // manually, so without this a close/unmount would discard the draft.
  useEffect(
    () => () => {
      const { key, content, dirty } = notesRef.current;
      if (dirty && notesLoadedRef.current && key) {
        void saveNotes(key, content).catch(() => {});
      }
    },
    [],
  );

  /* ---- Load PDF notes ---- */
  useEffect(() => {
    if (!paper) return;
    fetchAiData(paper.key).then((data) => {
      const notes = (data.pdfNotes as PdfNote[]) || [];
      setPdfNotes(notes);
    });
  }, [paper?.key]);

  const handleSavePdfNote = useCallback(
    async (
      note: {
        pageNumber: number;
        selectedText: string;
        translatedText: string;
      },
      switchTab?: boolean,
    ) => {
      if (!paper) return;
      try {
        const saved = await savePdfNote({
          key: paper.key,
          pageNumber: note.pageNumber,
          selectedText: note.selectedText,
          translatedText: note.translatedText,
        });
        // Refresh PDF notes from server
        const data = await fetchAiData(paper.key);
        const notes = (data.pdfNotes as PdfNote[]) || [];
        setPdfNotes(notes);
        if (switchTab) {
          setSidebarTab("notes");
        }
      } catch {
        // ignore
      }
    },
    [paper],
  );

  const handleSaveNotes = useCallback(async () => {
    if (!paper || notesError) return;
    setNotesSaving(true);
    try {
      await saveNotes(paper.key, notesContent);
      setNotesDirty(false);
    } catch {
      setNotesError("Failed to save notes; your changes are still in the editor.");
    } finally {
      setNotesSaving(false);
    }
  }, [paper, notesContent, notesError]);

  const handleSaveEdit = useCallback(async () => {
    if (!paper) return;
    setEditSaving(true);
    setEditError("");
    try {
      // The author field is edited as a structured list; drop any stale
      // string form so the backend uses the structured `authors` payload.
      const { author: _ignored, ...restFields } = editFields;
      const updated = await updatePaper(paper.key, {
        fields: restFields,
        authors: editAuthors,
      });
      // The backend re-keys the paper when author/year/title change; re-point
      // the open tab (and its cached paper) so it keeps tracking the same
      // record even before the next full refresh.
      if (updated?.previous_key && updated.key !== paper.key) {
        onPaperKeyChange?.(paper.key, updated.key, updated);
      }
      setInfoEditing(false);
      onRefresh();
    } catch (e: unknown) {
      setEditError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setEditSaving(false);
    }
  }, [paper, editFields, editAuthors, onRefresh, onPaperKeyChange]);

  const handleCancelEdit = useCallback(() => {
    setInfoEditing(false);
    setEditError("");
    if (paper) {
      populateEditFields(paper);
    }
  }, [paper, populateEditFields]);

  /* ---- body file detection (before early return for hooks) ---- */
  const bodyFile = paper ? getBodyFile(paper.files) : undefined;
  const hasPdf = !!bodyFile;

  /* ---- signed URL for the active file (hooks precede the early return) ---- */
  const fileToShow = activeLeftFile || (hasPdf ? bodyFile!.name : null);
  const fileViewerUrl = useFileUrl(paper?.key, fileToShow);

  const openFileExternally = useCallback(
    async (name: string, newTab: boolean) => {
      if (!paper) return;
      try {
        const url = await fetchFileUrl(paper.key, name);
        if (newTab) {
          window.open(url, "_blank");
        } else {
          window.location.href = url;
        }
      } catch {
        window.alert("Failed to open the file.");
      }
    },
    [paper],
  );

  /* ---- early return for null paper ---- */
  if (!paper) {
    return (
      <div className="paper-detail">
        <div className="paper-detail-empty">Select a paper to view details</div>
      </div>
    );
  }

  /* ---- download ---- */
  const startDownload = async () => {
    setDlLoading(true);
    setDlState(null);
    try {
      const result = await downloadPdf(paper.key);
      setDlState(result);
      if (result.status === "ok") {
        onRefresh();
      } else if (result.status === "auth_required" && result.auth_url) {
        startAuthFlow(result.auth_url.url);
      }
    } catch (e: unknown) {
      setDlState({
        status: "error",
        files: [],
        message: `Request failed: ${e instanceof Error ? e.message : e}`,
      });
    } finally {
      setDlLoading(false);
    }
  };

  const startAuthFlow = async (url: string) => {
    setPolling(true);
    let shouldRetry = false;
    try {
      if (window.electronAPI?.openAuthWindow) {
        // Electron: open an in-app sign-in window (shared session). Its
        // cookies — including HttpOnly ones — are returned when the user
        // closes the window, then stored for the Python downloader.
        const cookies = await window.electronAPI.openAuthWindow(url);
        if (cookies.length > 0) {
          try {
            await saveDownloadCookies(url, cookies);
          } catch {
            // Best-effort: still retry even if cookie storage failed.
          }
          shouldRetry = true;
        }
        // No cookies → the window was closed without signing in; leave the
        // auth_required notice up and let the user retry manually.
      } else {
        // Non-Electron (browser dev): open a popup and retry when it closes.
        const w = window.open(url, "_blank");
        if (w) {
          popupRef.current = w;
          pollTimerRef.current = setInterval(() => {
            if (w.closed) {
              if (pollTimerRef.current) clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
              startDownload();
            }
          }, 1000);
          return; // the poll timer triggers the retry
        }
        // Popup blocked — keep the auth_required notice; the user can
        // click "open it again" in the notice box.
      }
    } catch (err) {
      console.error("Auth flow failed:", err);
    }
    setPolling(false);
    // Retry the download, now with any cookies captured during sign-in.
    if (shouldRetry) startDownload();
  };

  const stopPolling = () => {
    setPolling(false);
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
    popupRef.current = null;
  };

  /* ---- label popover UI ---- */
  const appliedCount = (paper?.labels ?? []).filter(
    (l) => l !== "starred",
  ).length;

  const labelPopover = showLabelPopover ? (
    <div className="label-popover" ref={labelPopoverRef}>
      <div className="label-popover-header">
        <span className="label-popover-title">Labels</span>
        <button
          className="btn btn-small btn-cancel"
          onClick={handleClosePopover}
        >
          Cancel
        </button>
      </div>
      <div className="label-popover-body">
        <div className="label-popover-section">
          <div className="label-popover-section-title">Assigned labels</div>
          {allLabels.length === 0 ? (
            <div className="label-popover-empty">No labels yet</div>
          ) : (
            allLabels.map((li) => (
              <label key={li.name} className="label-popover-item">
                <input
                  type="checkbox"
                  checked={pendingLabels.includes(li.name)}
                  onChange={() => handleTogglePending(li.name)}
                />
                <span
                  className={`label-popover-item-name ${labelColorClass(li.name)}`}
                >
                  {li.name}
                </span>
              </label>
            ))
          )}
        </div>
        <div className="label-popover-section">
          <div className="label-popover-section-title">New label</div>
          <div className="label-popover-create">
            <input
              type="text"
              placeholder="Label name"
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateAndAddPending();
              }}
            />
            <button
              className="btn btn-small"
              onClick={handleCreateAndAddPending}
            >
              Create
            </button>
          </div>
        </div>
      </div>
      <div className="label-popover-actions">
        <button className="btn btn-primary" onClick={handleApplyLabels}>
          Apply
        </button>
      </div>
    </div>
  ) : null;

  /* ---- upload dialog ---- */
  const uploadDialog = showUploadDialog ? (
    <div
      className="upload-dialog-overlay"
      onClick={() => {
        if (!uploading) setShowUploadDialog(false);
      }}
    >
      <div
        className="upload-dialog"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="upload-dialog-header">
          <span>Upload files ({pendingUploadFiles.length} selected)</span>
          <button
            className="btn btn-small btn-cancel"
            onClick={() => {
              if (!uploading) setShowUploadDialog(false);
            }}
            disabled={uploading}
          >
            X
          </button>
        </div>
        <div className="upload-dialog-body">
          {/* File list */}
          <div className="upload-dialog-files">
            {pendingUploadFiles.map((f, idx) => {
              const result = uploadResults[idx];
              const statusClass =
                result?.status === "ok"
                  ? "upload-result-ok"
                  : result?.status === "duplicate"
                    ? "upload-result-duplicate"
                    : result?.status === "error"
                      ? "upload-result-error"
                      : "";
              return (
                <div
                  key={f.name}
                  className={`upload-dialog-file ${statusClass}`}
                >
                  <span className="upload-dialog-file-icon">
                    {result?.status === "ok"
                      ? "OK"
                      : result?.status === "duplicate"
                        ? "!"
                        : result?.status === "error"
                          ? "ERR"
                          : "FILE"}
                  </span>
                  <div className="upload-dialog-file-info">
                    <span className="upload-dialog-file-name">{f.name}</span>
                    {result?.status === "pending" && (
                      <input
                        type="text"
                        className="upload-dialog-display-name"
                        value={
                          uploadDisplayNames[f.name] ??
                          f.name.replace(/\.[^\.]+$/, "")
                        }
                        onChange={(e) =>
                          setUploadDisplayNames((prev) => ({
                            ...prev,
                            [f.name]: e.target.value,
                          }))
                        }
                        placeholder="Display name"
                        disabled={uploading}
                      />
                    )}
                    {result?.status === "ok" && result.message && (
                      <span className="upload-result-msg">
                        {result.message}
                      </span>
                    )}
                    {result?.status === "duplicate" && (
                      <span className="upload-result-msg">
                        {result.message}
                      </span>
                    )}
                    {result?.status === "error" && (
                      <span className="upload-result-msg">
                        {result.message}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="upload-dialog-field">
            <label>Description (applies to all files)</label>
            <textarea
              value={uploadDescription}
              onChange={(e) => setUploadDescription(e.target.value)}
              placeholder="Brief description (optional)"
              rows={2}
              disabled={uploading}
            />
          </div>
        </div>
        <div className="upload-dialog-actions">
          <button
            className="btn btn-cancel"
            onClick={() => {
              if (!uploading) setShowUploadDialog(false);
            }}
            disabled={uploading}
          >
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={pendingUploadFiles.length === 0 || uploading}
            onClick={handleUploadFileSubmit}
          >
            {uploading
              ? `Uploading... (${uploadResults.filter((r) => r.status !== "pending").length}/${pendingUploadFiles.length})`
              : uploadResults.some((r) => r.status !== "pending")
                ? "Done"
                : "Upload"}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  /* ---- info tab content ---- */
  function formatDate(iso: string | undefined): string | undefined {
    if (!iso) return undefined;
    try {
      const d = new Date(iso);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      const h = String(d.getHours()).padStart(2, "0");
      const mi = String(d.getMinutes()).padStart(2, "0");
      return `${y}-${mo}-${da} ${h}:${mi}`;
    } catch {
      return iso;
    }
  }

  const standardKeys = new Set([
    "key",
    "entry_type",
    "title",
    "author",
    "authors",
    "year",
    "journal",
    "journaltitle",
    "doi",
    "url",
    "volume",
    "number",
    "pages",
    "publisher",
    "abstract",
    "raw_bib",
    "files",
    "labels",
    "star",
    "added_at",
    "last_read_at",
  ]);
  const knownFieldLabels: Record<string, string> = {
    date: "Date",
    urldate: "URL Date",
    journaltitle: "Journal",
    booktitle: "Booktitle",
    shorttitle: "Short Title",
    langid: "Language",
    keywords: "Keywords",
    annotation: "Annotation",
    rights: "Rights",
    issn: "ISSN",
    isbn: "ISBN",
    pmid: "PMID",
    pmcid: "PMCID",
    archiveprefix: "Archive",
    primaryclass: "Primary Class",
    eprint: "Eprint",
    howpublished: "How Published",
    institution: "Institution",
    organization: "Organization",
    school: "School",
    series: "Series",
    chapter: "Chapter",
    edition: "Edition",
    translator: "Translator",
  };

  // Collect extra BibLaTeX fields not in the standard Paper interface
  const extraFields: [string, string][] = [];
  const paperAny = paper as any;
  for (const key of Object.keys(paperAny)) {
    if (standardKeys.has(key)) continue;
    const val = paperAny[key];
    if (val != null && val !== "") {
      const label =
        knownFieldLabels[key] || key.charAt(0).toUpperCase() + key.slice(1);
      extraFields.push([label, String(val)]);
    }
  }

  const metaFields: [string, string | undefined][] = [
    ["Key", paper.key],
    ["Type", paper.entry_type],
    ["Journal", paper.journal || paperAny.journaltitle],
    ["DOI", paper.doi],
    ["URL", paper.url],
    ["Volume", paper.volume],
    ["Issue", paper.number],
    ["Pages", paper.pages],
    ["Publisher", paper.publisher],
    ["Added", formatDate(paper.added_at)],
    ["Last Read", formatDate(paper.last_read_at)],
    ...extraFields,
  ];

  const renderMetaFields = () =>
    metaFields
      .filter(([, v]) => v)
      .map(([label, value]) => (
        <div className="detail-field" key={label}>
          <span className="field-label">{label}</span>
          <span className="field-value">
            {label === "DOI" && value ? (
              <a
                href={`https://doi.org/${value}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {value}
              </a>
            ) : label === "URL" && value ? (
              <a href={value} target="_blank" rel="noopener noreferrer">
                {value}
              </a>
            ) : (
              value
            )}
          </span>
        </div>
      ));

  /* ── Left panel content ────────────────────────────────────── */
  const activeFileTab = activeLeftFile;

  const renderLeftContent = () => {
    if (!fileToShow) {
      // No PDF or file selected — show placeholder: Title + Abstract + Translation
      return (
        <div className="paper-tab-left-content">
          <div style={{ overflow: "auto", padding: "16px" }}>
            <PaperAbstract paper={paper!} />
          </div>
        </div>
      );
    }

    const ft = getFileType(fileToShow);
    const className =
      ft === "pdf"
        ? "paper-tab-left-content paper-tab-left-content--pdf"
        : ft === "text"
          ? "paper-tab-left-content paper-tab-left-content--text"
          : "paper-tab-left-content";

    return (
      <div className={className}>
        {ft === "pdf" ? (
          fileViewerUrl ? (
            <PdfViewer
              url={fileViewerUrl}
              filename={fileToShow}
              paperKey={paper.key}
              active={active}
              onSaveNote={handleSavePdfNote}
              selectTarget={selectTarget}
              pdfNotes={pdfNotes}
            />
          ) : (
            <div className="file-viewer-text-loading">Loading…</div>
          )
        ) : ft === "image" ? (
          <div className="file-viewer-image">
            {fileViewerUrl && (
              <img
                src={fileViewerUrl}
                alt={fileToShow}
                className="file-viewer-image-img"
              />
            )}
          </div>
        ) : ft === "text" ? (
          fileViewerUrl ? (
            <TextViewer url={fileViewerUrl} filename={fileToShow} />
          ) : (
            <div className="file-viewer-text-loading">Loading…</div>
          )
        ) : (
          <div className="file-viewer-other">
            <p className="file-viewer-other-text">
              This file type cannot be previewed.
            </p>
            <button
              className="btn btn-primary"
              onClick={() => openFileExternally(fileToShow, true)}
            >
              Open file
            </button>
          </div>
        )}
      </div>
    );
  };

  /* ── Sidebar tabs ──────────────────────────────────────────── */
  const infoContent = (
    <div className="detail-info">
      <div className="detail-info-header">
        <div className="detail-info-title-row">
          <button
            className={`star-btn info-star-btn ${paper.star ? "starred" : ""}`}
            style={
              paper.star ? { color: getStarDef(paper.star).color } : undefined
            }
            title={
              paper.star
                ? `${getStarDef(paper.star).label} (click to unstar, quick double-click to change)`
                : "Star"
            }
            onClick={async () => {
              try {
                const now = Date.now();
                let newStar: string | null;
                if (!paper.star) {
                  await setStar(paper.key, "yellow");
                  newStar = "yellow";
                } else {
                  const lastClick = lastStarClickRef.current[paper.key] || 0;
                  if (now - lastClick < 1000) {
                    const next = nextStarColor(paper.star);
                    await setStar(paper.key, next);
                    newStar = next;
                  } else {
                    await removeStar(paper.key);
                    newStar = null;
                  }
                }
                lastStarClickRef.current[paper.key] = now;
                onStarChange?.(paper.key, newStar);
              } catch {}
            }}
          >
            {starChar(paper.star)}
          </button>
          <div className="detail-info-title-text">
            <TranslatableTitle
              title={paper.title || "(no title)"}
              translatedTitle={transData?.title}
              translating={false}
            />
            {paperAuthors(paper).length > 0 && (
              <div className="detail-info-authors">
                {formatAuthorsDisplay(paperAuthors(paper))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="detail-section">
        <div
          className="detail-section-title"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span>Details</span>
          {!infoEditing && (
            <button
              className="btn btn-small"
              onClick={() => {
                if (paper) {
                  populateEditFields(paper);
                }
                setInfoEditing(true);
              }}
            >
              Edit
            </button>
          )}
        </div>
        {infoEditing ? (
          <>
            {editError && <div className="dialog-error">{editError}</div>}
            {[
              ["title", "Title"],
              ["year", "Year"],
              ["journal", "Journal"],
              ["doi", "DOI"],
              ["url", "URL"],
              ["volume", "Volume"],
              ["number", "Number"],
              ["pages", "Pages"],
              ["publisher", "Publisher"],
            ].map(([field, label]) => (
              <div className="detail-field" key={field}>
                <span className="field-label">{label}</span>
                <input
                  className="dialog-input"
                  type="text"
                  value={editFields[field] || ""}
                  onChange={(e) =>
                    setEditFields((prev) => ({
                      ...prev,
                      [field]: e.target.value,
                    }))
                  }
                  disabled={editSaving}
                  style={{ width: "100%" }}
                />
              </div>
            ))}
            <div className="detail-field">
              <span className="field-label">Authors</span>
              <AuthorEditor
                authors={editAuthors}
                onChange={setEditAuthors}
                disabled={editSaving}
              />
            </div>
            <div className="detail-field" key="abstract">
              <span className="field-label">Abstract</span>
              <textarea
                className="dialog-input"
                value={editFields["abstract"] || ""}
                onChange={(e) =>
                  setEditFields((prev) => ({
                    ...prev,
                    abstract: e.target.value,
                  }))
                }
                disabled={editSaving}
                style={{ width: "100%", minHeight: "60px", resize: "vertical" }}
              />
            </div>
            <div className="sidebar-actions" style={{ gap: "8px" }}>
              <button
                className="btn btn-primary"
                onClick={handleSaveEdit}
                disabled={editSaving}
                style={{ flex: 1 }}
              >
                {editSaving && <span className="spinner" />}
                {editSaving ? "Saving..." : "Save"}
              </button>
              <button
                className="btn"
                onClick={() => {
                  setInfoEditing(false);
                  setEditError("");
                }}
                disabled={editSaving}
                style={{ flex: 1 }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          renderMetaFields()
        )}
      </div>

      {view === "library" && (
        <div className="detail-section">
          <div className="detail-section-title">Labels</div>
          <div className="sidebar-actions">
            <div className="label-sidebar-wrap">
              <button
                className="btn btn-secondary label-toolbar-btn"
                onClick={() => setShowLabelPopover((v) => !v)}
              >
                Labels
                {appliedCount > 0 && (
                  <span className="label-toolbar-count">{appliedCount}</span>
                )}
              </button>
              {labelPopover}
            </div>

            {(paper?.labels?.filter((l) => l !== "starred").length ?? 0) >
              0 && (
              <div className="sidebar-label-tags">
                {(paper?.labels ?? [])
                  .filter((lbl) => lbl !== "starred")
                  .map((lbl) => (
                    <span
                      key={lbl}
                      className={`label-tag ${labelColorClass(lbl)}`}
                    >
                      {lbl}
                    </span>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {view === "trash" && onRestore && (
        <div className="detail-section">
          <div className="detail-section-title">Paper</div>
          <div className="sidebar-actions">
            <button className="btn btn-secondary" onClick={onRestore}>
              Restore
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const filesContent = (
    <div className="detail-info">
      <div className="detail-section">
        <div className="detail-section-title">Files ({paper.files.length})</div>
        {paper.files.length === 0 ? (
          <p className="detail-empty-hint">No files yet.</p>
        ) : (
          <ul className="detail-files">
            {paper.files.map((a, index) => (
              <li
                key={a.name}
                className={`detail-file-item${activeFileTab === a.name ? " detail-file-item--viewing" : ""}`}
              >
                <div className="detail-file-info">
                  {editingAttName === a.name ? (
                    <div className="detail-file-edit">
                      <div className="detail-file-edit-row">
                        <input
                          type="text"
                          value={editingDisplayName}
                          onChange={(e) =>
                            setEditingDisplayName(e.target.value)
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSaveEditName();
                            if (e.key === "Escape") handleCancelEditName();
                          }}
                          autoFocus
                        />
                      </div>
                      <div className="detail-file-edit-row">
                        <textarea
                          value={editingDescription}
                          onChange={(e) =>
                            setEditingDescription(e.target.value)
                          }
                          placeholder="Brief description of this file..."
                          rows={2}
                        />
                      </div>
                      <div className="detail-file-edit-actions">
                        <button
                          className="btn btn-small btn-cancel"
                          onClick={handleCancelEditName}
                        >
                          Cancel
                        </button>
                        <button
                          className="btn btn-small"
                          onClick={handleSaveEditName}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="detail-file-body">
                        <span className="detail-file-type">
                          {a.name.toLowerCase().endsWith(".pdf")
                            ? "PDF"
                            : a.name.match(/\.(png|jpg|jpeg|gif|webp)$/i)
                              ? "IMG"
                              : a.name.toLowerCase().endsWith(".zip")
                                ? "ZIP"
                                : "FILE"}
                        </span>
                        <div className="detail-file-meta">
                          <a
                            href="#"
                            className="detail-file-link"
                            onClick={(e) => {
                              e.preventDefault();
                              setActiveLeftFile(a.name);
                            }}
                          >
                            <span className="detail-file-name">
                              {a.display_name || a.name}
                            </span>
                          </a>
                          <span className="detail-file-filename">{a.name}</span>
                          <span className="file-size">
                            {formatSize(a.size)}
                          </span>
                          <div className="detail-file-badges">
                            {a.name.toLowerCase().endsWith(".pdf") &&
                              index === 0 && (
                                <span className="detail-file-badge badge-body">
                                  Default
                                </span>
                              )}
                            {activeFileTab === a.name && (
                              <span className="detail-file-badge badge-viewing">
                                Viewing
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
                {a.description && (
                  <div className="detail-file-desc">{a.description}</div>
                )}
                {editingAttName !== a.name && (
                  <div className="detail-file-actions">
                    <span className="detail-file-actions-group">
                      <button
                        className="btn btn-small"
                        title="Rename"
                        onClick={() => handleStartEditName(a)}
                      >
                        Rename
                      </button>
                      <button
                        className="btn btn-small"
                        title="Show in folder"
                        onClick={() => handleShowFile(a.name)}
                      >
                        Show file
                      </button>
                      <button
                        className="btn btn-small"
                        title="Open in new tab"
                        onClick={() => openFileExternally(a.name, true)}
                      >
                        Open
                      </button>
                      {a.name.toLowerCase().endsWith(".pdf") && index !== 0 && (
                        <button
                          className="btn btn-small"
                          title="Set as default PDF for left panel"
                          onClick={() => handleSetDefault(a.name)}
                        >
                          Set as default
                        </button>
                      )}
                    </span>
                    <span className="detail-file-actions-sep" />
                    <span className="detail-file-actions-group">
                      <button
                        className="btn btn-small"
                        title="Move up"
                        disabled={index === 0}
                        onClick={() => handleMoveFile(index, -1)}
                      >
                        Up
                      </button>
                      <button
                        className="btn btn-small"
                        title="Move down"
                        disabled={index === paper.files.length - 1}
                        onClick={() => handleMoveFile(index, 1)}
                      >
                        Down
                      </button>
                    </span>
                    {confirmDeleteAtt === a.name ? (
                      <span className="detail-file-confirm-delete">
                        <button
                          className="btn btn-small btn-danger"
                          onClick={() => handleDeleteFile(a.name)}
                        >
                          Confirm
                        </button>
                        <button
                          className="btn btn-small btn-cancel"
                          onClick={() => setConfirmDeleteAtt(null)}
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        className="btn btn-small btn-danger"
                        title="Delete file"
                        onClick={() => setConfirmDeleteAtt(a.name)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {view === "library" && (
        <div className="detail-section">
          <div className="detail-section-title">Actions</div>
          <div className="sidebar-actions">
            <button
              className="btn btn-primary"
              onClick={startDownload}
              disabled={dlLoading || polling}
            >
              {dlLoading
                ? "Checking..."
                : polling
                  ? "Authenticating..."
                  : "Fetch full text"}
            </button>
            <button
              className="btn btn-secondary"
              onClick={handleOpenUploadDialog}
            >
              {uploading ? "Uploading..." : "Upload"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.gif,.zip"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                if (files.length > 0) {
                  setPendingUploadFiles(files);
                  const names: Record<string, string> = {};
                  for (const f of files) {
                    names[f.name] = f.name.replace(/\.[^\.]+$/, "");
                  }
                  setUploadDisplayNames(names);
                  setUploadDescription("");
                  setUploadResults(
                    files.map(() => ({ name: "", status: "pending" })),
                  );
                  setShowUploadDialog(true);
                }
                if (fileInputRef.current) fileInputRef.current.value = "";
              }}
            />
            {polling && (
              <button className="btn btn-small" onClick={stopPolling}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const bibtexContent = (
    <div className="detail-info">
      <div className="detail-section">
        <div className="detail-section-title">BibTeX</div>
        <pre className="detail-bibtex">{paper.raw_bib}</pre>
      </div>
    </div>
  );

  const notesTabContent = (
    <div className="detail-info notes-panel">
      <div className="notes-toolbar">
        <button
          className={`btn btn-small ${!notesPreview ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setNotesPreview(false)}
        >
          Edit
        </button>
        <button
          className={`btn btn-small ${notesPreview ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setNotesPreview(true)}
        >
          Preview
        </button>
        <span style={{ flex: 1 }} />
        {notesDirty && <span className="notes-unsaved">Unsaved changes</span>}
        {notesError && <span className="notes-unsaved">{notesError}</span>}
        <button
          className="btn btn-small btn-primary"
          onClick={handleSaveNotes}
          disabled={notesSaving || !notesDirty || !!notesError}
        >
          {notesSaving ? "Saving..." : "Save"}
        </button>
      </div>
      {notesLoading ? (
        <p className="ai-panel-muted">Loading notes...</p>
      ) : notesPreview ? (
        <div
          className="notes-preview"
          dangerouslySetInnerHTML={md(notesContent)}
        />
      ) : (
        <textarea
          id="notes-editor-textarea"
          className="notes-editor"
          value={notesContent}
          disabled={!!notesError}
          onChange={(e) => {
            setNotesContent(e.target.value);
            setNotesDirty(true);
          }}
          placeholder="Write your notes in Markdown..."
        />
      )}
      {pdfNotes.length > 0 && (
        <div className="pdf-notes-section">
          <div className="pdf-notes-section-title">
            PDF Notes ({pdfNotes.length})
          </div>
          {pdfNotes
            .slice()
            .reverse()
            .map((note: PdfNote) => (
              <div key={note.id} className="pdf-note-item">
                <div
                  className="pdf-note-item-body"
                  onClick={() =>
                    setSelectTarget({
                      pageNumber: note.pageNumber,
                      text: note.selectedText,
                    })
                  }
                >
                  <div className="pdf-note-item-header">
                    <span className="pdf-note-item-page">
                      Page {note.pageNumber}
                    </span>
                  </div>
                  <div className="pdf-note-item-text">
                    "{note.selectedText.slice(0, 80)}
                    {note.selectedText.length > 80 ? "..." : ""}"
                  </div>
                  {editingPdfNoteId === note.id ? (
                    <textarea
                      className="pdf-note-edit-textarea"
                      value={editingPdfNoteText}
                      onChange={(e) => setEditingPdfNoteText(e.target.value)}
                      rows={3}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <div className="pdf-note-item-trans">
                      {note.translatedText}
                    </div>
                  )}
                </div>
                <div className="pdf-note-item-actions">
                  {editingPdfNoteId === note.id ? (
                    <>
                      <button
                        className="btn btn-small btn-primary"
                        onClick={async () => {
                          if (!paper) return;
                          try {
                            await updatePdfNote({
                              key: paper.key,
                              noteId: note.id,
                              translatedText: editingPdfNoteText,
                            });
                            const data = await fetchAiData(paper.key);
                            const notes = (data.pdfNotes as PdfNote[]) || [];
                            setPdfNotes(notes);
                            setEditingPdfNoteId(null);
                          } catch {}
                        }}
                      >
                        Save
                      </button>
                      <button
                        className="btn btn-small"
                        onClick={() => setEditingPdfNoteId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="pdf-note-icon-btn"
                        title="Edit"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingPdfNoteId(note.id);
                          setEditingPdfNoteText(note.translatedText);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        className="pdf-note-icon-btn pdf-note-icon-btn--danger"
                        title="Delete"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!paper) return;
                          try {
                            await deletePdfNote({
                              key: paper.key,
                              noteId: note.id,
                            });
                            const data = await fetchAiData(paper.key);
                            const notes = (data.pdfNotes as PdfNote[]) || [];
                            setPdfNotes(notes);
                          } catch {}
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
        </div>
      )}
    </div>
  );

  // The Edit tab shows the form directly plus the paper key, so the user
  // can see the identifier that will be regenerated when author/year/title
  // are saved (per docs/key-conventions.md §5).
  const editContent = !paper ? null : (
    <div className="detail-info">
      <div className="detail-section">
        <div className="detail-section-title">Edit Fields</div>
        <div className="detail-field">
          <span className="field-label">Key</span>
          <span className="field-value">{paper.key}</span>
        </div>
        {editError && <div className="dialog-error">{editError}</div>}
        {[
          ["title", "Title"],
          ["year", "Year"],
          ["journal", "Journal"],
          ["doi", "DOI"],
          ["url", "URL"],
          ["volume", "Volume"],
          ["number", "Number"],
          ["pages", "Pages"],
          ["publisher", "Publisher"],
        ].map(([field, label]) => (
          <div className="detail-field" key={field}>
            <span className="field-label">{label}</span>
            <input
              className="dialog-input"
              type="text"
              value={editFields[field] || ""}
              onChange={(e) =>
                setEditFields((prev) => ({ ...prev, [field]: e.target.value }))
              }
              disabled={editSaving}
              style={{ width: "100%" }}
            />
          </div>
        ))}
        <div className="detail-field">
          <span className="field-label">Authors</span>
          <AuthorEditor
            authors={editAuthors}
            onChange={setEditAuthors}
            disabled={editSaving}
          />
        </div>
        <div className="detail-field" key="abstract">
          <span className="field-label">Abstract</span>
          <textarea
            className="dialog-input"
            value={editFields["abstract"] || ""}
            onChange={(e) =>
              setEditFields((prev) => ({
                ...prev,
                abstract: e.target.value,
              }))
            }
            disabled={editSaving}
            style={{ width: "100%", minHeight: "80px", resize: "vertical" }}
          />
        </div>
      </div>
      <div className="sidebar-actions" style={{ gap: "8px" }}>
        <button
          className="btn btn-primary"
          onClick={handleSaveEdit}
          disabled={editSaving}
          style={{ flex: 1 }}
        >
          {editSaving && <span className="spinner" />}
          {editSaving ? "Saving..." : "Save"}
        </button>
        <button
          className="btn"
          onClick={handleCancelEdit}
          disabled={editSaving}
          style={{ flex: 1 }}
        >
          Cancel
        </button>
      </div>
    </div>
  );

  const sidebarTabs = [
    {
      id: "abstract",
      label: "Abstract",
      content: <PaperAbstract paper={paper} />,
    },
    { id: "info", label: "Info", content: infoContent },
    { id: "edit", label: "Edit", content: editContent },
    { id: "files", label: "Files", content: filesContent },
    { id: "notes", label: "Notes", content: notesTabContent },
    { id: "ai", label: "AI", content: <AiPanel paper={paper} /> },
    {
      id: "citations",
      label: "Citations",
      content: <CitationPanel paperKey={paper.key} onOpenPaper={onOpenPaper} />,
    },
    { id: "bibtex", label: "BibTeX", content: bibtexContent },
  ];

  return (
    <div className="paper-tab">
      {/* Download status */}
      {dlState && (
        <div className={`detail-alert detail-alert--${dlState.status}`}>
          <button
            className="detail-alert-close"
            onClick={() => setDlState(null)}
            title="Dismiss"
          >
            &times;
          </button>
          <p>{dlState.message}</p>
          {dlState.status === "ok" && dlState.files.length > 0 && (
            <ul className="detail-alert-files">
              {dlState.files.map((f) => (
                <li key={f.name}>
                  <a
                    href="#"
                    onClick={(event) => {
                      event.preventDefault();
                      void openFileExternally(f.name, true);
                    }}
                  >
                    {f.name}
                  </a>
                  <span className="source-label">({f.label})</span>
                </li>
              ))}
            </ul>
          )}
          {dlState.status === "auth_required" && dlState.auth_url && (
            <div className="detail-auth-box">
              <p>
                A window has been opened for you to sign in at{" "}
                <strong>{dlState.auth_url.label}</strong>. After logging in,
                close it and the download will retry automatically.
              </p>
              <p className="detail-auth-hint">
                If the window did not open,{" "}
                <button
                  className="btn btn-small"
                  onClick={() => startAuthFlow(dlState.auth_url!.url)}
                >
                  click here
                </button>{" "}
                to open it again.
              </p>
            </div>
          )}
          {dlState.errors && dlState.errors.length > 0 && (
            <details className="detail-errors">
              <summary>Details</summary>
              <ul>
                {dlState.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {/* Show PDF file path dialog */}
      {showPdfPath && (
        <div
          className="path-dialog-overlay"
          onClick={() => setShowPdfPath(null)}
        >
          <div
            className="path-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="path-dialog-header">
              <span>PDF file location</span>
              <button
                className="btn btn-small btn-cancel"
                onClick={() => setShowPdfPath(null)}
              >
                X
              </button>
            </div>
            <div className="path-dialog-body">
              <code className="file-path-code" ref={pathCodeRef}>
                {showPdfPath}
              </code>
            </div>
            <div className="path-dialog-actions">
              <button
                className="btn btn-secondary"
                onClick={() => setShowPdfPath(null)}
              >
                Close
              </button>
              <button className="btn btn-primary" onClick={handleCopyPath}>
                Copy
              </button>
            </div>
          </div>
        </div>
      )}

      {copied && <div className="copy-toast">Copied!</div>}

      {uploadDialog}

      {/* Main content: left viewer + right sidebar */}
      <div className="paper-tab-body">
        <div className="paper-tab-left">{renderLeftContent()}</div>
        {onSidebarResize && (
          <ResizableHandle
            onResize={onSidebarResize}
            onDblClick={onSidebarToggle}
          />
        )}
        <div className="paper-tab-sidebar" style={{ width: sidebarWidth }}>
          <Tabs
            tabs={sidebarTabs}
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            keepMounted
          />
        </div>
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
