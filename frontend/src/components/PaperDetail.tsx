import { useState, useRef, useEffect, useCallback } from "react";
import { marked } from "marked";
import type { Paper } from "../types";
import {
  attachmentUrl,
  downloadPdf,
  uploadAttachment,
  updateAttachmentMeta,
  deleteAttachment,
  fetchLabels,
  createLabel,
  addPaperLabel,
  removePaperLabel,
  setStar,
  removeStar,
  fetchConfig,
  translatePaper,
  fetchAiData,
} from "../api";
import type { DownloadResult } from "../api";
import type { LabelInfo, Attachment } from "../types";
import { labelColorClass } from "../labelColors";
import { getStarDef, nextStarColor, starChar } from "../starColors";
import AiPanel from "./AiPanel";
import PdfViewer from "./PdfViewer";
import Tabs from "./Tabs";

function md(text: string): { __html: string } {
  return { __html: marked.parse(text, { async: false }) as string };
}

function getBodyAttachment(atts?: Attachment[]): Attachment | undefined {
  if (!atts) return undefined;
  // Prefer the one explicitly marked as body
  const body = atts.find((a) => a.is_body);
  if (body) return body;
  // Fallback: first PDF
  return atts.find((a) => a.name.toLowerCase().endsWith(".pdf"));
}

interface Props {
  paper: Paper | null;
  view: "library" | "trash";
  onTrash?: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
  onRefresh: () => void;
  onStarChange?: (key: string, star: string | null) => void;
}

export default function PaperDetail({
  paper,
  view,
  onTrash,
  onRestore,
  onDeleteForever,
  onRefresh,
  onStarChange,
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
  const [uploadDisplayName, setUploadDisplayName] = useState("");
  const [uploadIsBody, setUploadIsBody] = useState(false);
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  /* ---- Attachment editing ---- */
  const [editingAttName, setEditingAttName] = useState<string | null>(null);
  const [editingDisplayName, setEditingDisplayName] = useState("");
  const [editingDescription, setEditingDescription] = useState("");
  const [confirmDeleteAtt, setConfirmDeleteAtt] = useState<string | null>(null);

  /* ---- AI translation state ---- */
  const [transResult, setTransResult] = useState<{
    title: string;
    abstract: string;
  } | null>(null);
  const [transLoading, setTransLoading] = useState(false);
  const [transError, setTransError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const labelPopoverRef = useRef<HTMLDivElement>(null);
  const pathCodeRef = useRef<HTMLElement>(null);
  const lastStarClickRef = useRef<Record<string, number>>({});

  // Sync applied labels when paper changes (for tags row rendering)
  // Pending labels are managed separately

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
    setTransResult(null);
    setTransLoading(false);
    setTransError("");
  }, [paper?.key]);

  /* ---- label popover: pending-changes model ---- */

  const handleClosePopover = useCallback(() => {
    setShowLabelPopover(false);
    setNewLabelName("");
    setPendingLabels([]);
  }, []);

  // Toggle a label in the pending set only (no API call yet)
  const handleTogglePending = useCallback((label: string) => {
    setPendingLabels((prev) =>
      prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label],
    );
  }, []);

  // Create a new label on the server and add it to pending
  const handleCreateAndAddPending = useCallback(async () => {
    const name = newLabelName.trim();
    if (!name) return;
    // Add to pending immediately
    setPendingLabels((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setNewLabelName("");
    try {
      await createLabel(name);
      const updated = await fetchLabels();
      setAllLabels(updated);
    } catch {
      // If creation failed, revert from pending
      setPendingLabels((prev) => prev.filter((l) => l !== name));
    }
  }, [newLabelName]);

  /* ---- show in folder ---- */
  const handleShowPdfFile = useCallback(async () => {
    const bodyAtt = getBodyAttachment(paper?.attachments);
    const att =
      bodyAtt ||
      paper?.attachments?.find((a) => a.name.toLowerCase().endsWith(".pdf"));
    if (!att) return;
    try {
      const config = await fetchConfig();

      // Electron: open the native file manager directly
      const electronAPI = (window as any).electronAPI;
      if (electronAPI?.isElectron) {
        const filePath = `${config.localDataDir}/papers/${paper!.key}/attachments/${att.name}`;
        electronAPI.showItemInFolder(filePath);
        return;
      }

      // Web/Docker: show the host-side path in a dialog
      if (!config.localDataDirHost) return;
      const filePath = `${config.localDataDirHost}/papers/${paper!.key}/attachments/${att.name}`;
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
      console.error("Failed to get attachment path:", e);
    }
  }, [paper?.key, paper?.attachments]);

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
    setUploadDisplayName("");
    setUploadIsBody(false);
    setUploadDescription("");
    setUploadFile(null);
    setShowUploadDialog(true);
  };

  const handleUploadFileSubmit = async () => {
    if (!uploadFile) return;
    setUploading(true);
    try {
      await uploadAttachment(
        paper!.key,
        uploadFile,
        uploadDisplayName || uploadFile.name,
        uploadIsBody,
        uploadDescription || undefined,
      );
      onRefresh();
      setDlState(null);
      setShowUploadDialog(false);
      setUploadFile(null);
      setUploadDisplayName("");
      setUploadIsBody(false);
      setUploadDescription("");
    } catch (err: unknown) {
      alert(
        `Upload failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
    } finally {
      setUploading(false);
    }
  };

  /* ---- attachment editing ---- */
  const handleStartEditName = (att: Attachment) => {
    setEditingAttName(att.name);
    setEditingDisplayName(att.display_name || att.name);
    setEditingDescription(att.description || "");
  };

  const handleSaveEditName = async () => {
    if (!editingAttName || !paper) return;
    const name = editingDisplayName.trim() || editingAttName;
    try {
      await updateAttachmentMeta(paper.key, editingAttName, {
        display_name: name,
        description: editingDescription || undefined,
      });
      onRefresh();
    } catch (err: unknown) {
      console.error("Failed to update attachment metadata:", err);
    }
    setEditingAttName(null);
  };

  const handleCancelEditName = () => {
    setEditingAttName(null);
  };

  const handleSetAsBody = async (filename: string) => {
    if (!paper) return;
    try {
      await updateAttachmentMeta(paper.key, filename, { is_body: true });
      onRefresh();
    } catch (err: unknown) {
      console.error("Failed to set body attachment:", err);
    }
  };

  const handleDeleteAttachment = async (filename: string) => {
    if (!paper) return;
    try {
      await deleteAttachment(paper.key, filename);
      onRefresh();
      setConfirmDeleteAtt(null);
    } catch (err: unknown) {
      console.error("Failed to delete attachment:", err);
    }
  };

  // Apply all pending label changes at once
  const handleApplyLabels = useCallback(async () => {
    if (!paper) return;
    const currentLabels = paper.labels ?? [];
    const toAdd = pendingLabels.filter((l) => !currentLabels.includes(l));
    const toRemove = currentLabels.filter((l) => !pendingLabels.includes(l));

    try {
      // Batch all changes
      const ops = [
        ...toAdd.map((l) => addPaperLabel(paper.key, l)),
        ...toRemove.map((l) => removePaperLabel(paper.key, l)),
      ];
      await Promise.all(ops);
      onRefresh();
    } catch {
      // Revert pending on failure
      setPendingLabels([...currentLabels]);
    } finally {
      handleClosePopover();
    }
  }, [paper, pendingLabels, onRefresh, handleClosePopover]);

  /* ---- AI translate ---- */

  useEffect(() => {
    if (!paper) return;
    fetchAiData(paper.key)
      .then((data) => {
        const t = data.translate as
          | { result: { title: string; abstract: string } }
          | undefined;
        if (t?.result) {
          setTransResult(t.result);
        }
      })
      .catch(() => {});
  }, [paper?.key]);

  const handleTranslate = useCallback(async () => {
    if (!paper) return;
    setTransLoading(true);
    setTransError("");
    try {
      const data = await translatePaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
      });
      setTransResult(data);
    } catch (e: unknown) {
      setTransError(e instanceof Error ? e.message : "Translation failed");
    } finally {
      setTransLoading(false);
    }
  }, [paper]);

  /* ---- early return for null paper ---- */
  if (!paper) {
    return (
      <div className="paper-detail">
        <div className="paper-detail-empty">Select a paper to view details</div>
      </div>
    );
  }

  /* ---- body attachment detection ---- */
  const bodyAttachment = getBodyAttachment(paper.attachments);
  const hasPdf = !!bodyAttachment;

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

  /* ---- auth popup + polling ---- */
  const startAuthFlow = (authUrl: string) => {
    setPolling(true);
    popupRef.current = window.open(authUrl, "auth", "width=800,height=700");

    pollTimerRef.current = setInterval(async () => {
      if (!popupRef.current || popupRef.current.closed) {
        stopPolling();
        setDlState((prev) =>
          prev
            ? { ...prev, message: "Authentication cancelled. Try again." }
            : {
                status: "error",
                files: [],
                message: "Authentication cancelled.",
              },
        );
        return;
      }
      try {
        const result = await downloadPdf(paper.key);
        if (result.status === "ok") {
          stopPolling();
          setDlState(result);
          onRefresh();
        }
      } catch {
        // ignore polling errors
      }
    }, 3000);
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

  /* ---- Labels popover ---- */
  const appliedCount = paper?.labels?.length ?? 0;

  const labelPopover = showLabelPopover && view === "library" && (
    <div className="label-popover" ref={labelPopoverRef}>
      <div className="label-popover-header">
        <span className="label-popover-title">Label paper</span>
      </div>
      <div className="label-popover-body">
        {/* All labels as checkboxes */}
        {allLabels.length === 0 && (
          <div className="label-popover-empty">
            No labels yet. Create one below.
          </div>
        )}
        {allLabels.length > 0 && (
          <div className="label-popover-section">
            {allLabels.map((li) => (
              <label key={li.name} className="label-popover-item">
                <input
                  type="checkbox"
                  checked={pendingLabels.includes(li.name)}
                  onChange={() => handleTogglePending(li.name)}
                />
                <span className="label-popover-item-name">{li.name}</span>
              </label>
            ))}
          </div>
        )}
        {/* Create new label */}
        <div className="label-popover-create">
          <input
            type="text"
            placeholder="Create new label..."
            value={newLabelName}
            onChange={(e) => setNewLabelName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateAndAddPending();
            }}
            autoFocus
          />
          {newLabelName.trim() && (
            <button
              className="btn btn-small"
              onClick={handleCreateAndAddPending}
            >
              Add
            </button>
          )}
        </div>
        {/* Action buttons */}
        <div className="label-popover-actions">
          <button
            className="btn btn-small btn-cancel"
            onClick={handleClosePopover}
          >
            Cancel
          </button>
          <button
            className="btn btn-primary btn-small"
            onClick={handleApplyLabels}
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );

  /* ---- Upload dialog ---- */
  const uploadDialog = showUploadDialog && view === "library" && (
    <div
      className="upload-dialog-overlay"
      onClick={() => setShowUploadDialog(false)}
    >
      <div className="upload-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="upload-dialog-header">
          <span>Upload attachment</span>
          <button
            className="btn btn-small btn-cancel"
            onClick={() => setShowUploadDialog(false)}
          >
            X
          </button>
        </div>
        <div className="upload-dialog-body">
          {!uploadFile && (
            <button
              className="btn btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              Select file...
            </button>
          )}
          {uploadFile && (
            <>
              <div className="upload-dialog-file">
                <span className="upload-dialog-file-icon">
                  {uploadFile.name.endsWith(".pdf") ? "PDF" : "FILE"}
                </span>
                <span className="upload-dialog-file-name">
                  {uploadFile.name}
                </span>
                <span className="file-size">
                  ({formatSize(uploadFile.size)})
                </span>
              </div>
              <div className="upload-dialog-field">
                <label>Display name</label>
                <input
                  type="text"
                  value={uploadDisplayName}
                  onChange={(e) => setUploadDisplayName(e.target.value)}
                  placeholder={uploadFile.name}
                />
              </div>
              <div className="upload-dialog-field">
                <label>Description (optional)</label>
                <textarea
                  value={uploadDescription}
                  onChange={(e) => setUploadDescription(e.target.value)}
                  placeholder="Brief description of this file..."
                  rows={2}
                />
              </div>
              <label className="upload-dialog-checkbox">
                <input
                  type="checkbox"
                  checked={uploadIsBody}
                  onChange={(e) => setUploadIsBody(e.target.checked)}
                />
                <span>Mark as body (full text)</span>
              </label>
              <div className="upload-dialog-actions">
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    setUploadFile(null);
                    fileInputRef.current?.click();
                  }}
                >
                  Change file
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handleUploadFileSubmit}
                  disabled={uploading}
                >
                  {uploading ? "Uploading..." : "Upload"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  /* ---- info tab content ---- */
  function formatDate(iso: string | undefined): string | undefined {
    if (!iso) return undefined;
    try {
      const d = new Date(iso);
      return d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }

  const metaFields: [string, string | undefined][] = [
    ["Key", paper.key],
    ["Type", paper.entry_type],
    ["Journal", paper.journal],
    ["DOI", paper.doi],
    ["URL", paper.url],
    ["Volume", paper.volume],
    ["Issue", paper.number],
    ["Pages", paper.pages],
    ["Publisher", paper.publisher],
    ["Added", formatDate(paper.added_at)],
    ["Last Read", formatDate(paper.last_read_at)],
  ];

  const infoContent = (
    <div className="detail-info">
      {/* Title & Authors */}
      <div className="detail-info-header">
        <div className="detail-info-title">{paper.title || "(no title)"}</div>
        {paper.author && (
          <div className="detail-info-authors">{paper.author}</div>
        )}
      </div>

      {/* Metadata */}
      <div className="detail-section">
        <div className="detail-section-title">Details</div>
        {metaFields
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
          ))}
      </div>

      {/* Attachments */}
      <div className="detail-section">
        <div className="detail-section-title">
          Attachments ({paper.attachments.length})
        </div>
        {paper.attachments.length === 0 ? (
          <p className="detail-empty-hint">No attachments yet.</p>
        ) : (
          <ul className="detail-attachments">
            {paper.attachments.map((a) => (
              <li key={a.name} className="detail-attachment-item">
                <div className="detail-attachment-info">
                  {editingAttName === a.name ? (
                    <div className="detail-attachment-edit">
                      <div className="detail-attachment-edit-row">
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
                      <div className="detail-attachment-edit-row">
                        <textarea
                          value={editingDescription}
                          onChange={(e) =>
                            setEditingDescription(e.target.value)
                          }
                          placeholder="Brief description of this file..."
                          rows={2}
                        />
                      </div>
                      <div className="detail-attachment-edit-actions">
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
                      <a
                        href={attachmentUrl(paper.key, a.name)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="detail-attachment-link"
                      >
                        <span className="detail-attachment-name">
                          {a.display_name || a.name}
                        </span>
                        <span className="detail-attachment-filename">
                          {a.name}
                        </span>
                        <span className="file-size">
                          ({formatSize(a.size)})
                        </span>
                      </a>
                      {a.is_body && (
                        <span className="detail-attachment-badge badge-body">
                          Body
                        </span>
                      )}
                      {a.description && (
                        <div className="detail-attachment-desc">
                          {a.description}
                        </div>
                      )}
                    </>
                  )}
                </div>
                {editingAttName !== a.name && (
                  <div className="detail-attachment-actions">
                    <button
                      className="btn btn-small"
                      title="Rename"
                      onClick={() => handleStartEditName(a)}
                    >
                      Rename
                    </button>
                    {!a.is_body && (
                      <button
                        className="btn btn-small"
                        title="Set as body (full text)"
                        onClick={() => handleSetAsBody(a.name)}
                      >
                        Set as body
                      </button>
                    )}
                    {confirmDeleteAtt === a.name ? (
                      <span className="detail-attachment-confirm-delete">
                        <button
                          className="btn btn-small btn-danger"
                          onClick={() => handleDeleteAttachment(a.name)}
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
                        title="Delete attachment"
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
    </div>
  );

  const summaryContent = (
    <div className="detail-info">
      {/* Abstract (English) */}
      {paper.abstract && (
        <div className="detail-section">
          <div className="detail-section-title">Abstract</div>
          <div className="detail-abstract">{paper.abstract}</div>
        </div>
      )}

      {/* AI Translation */}
      <div className="detail-section">
        <div className="detail-section-title">
          Translation
          {!transResult && !transLoading && (
            <button
              className="btn btn-small"
              onClick={handleTranslate}
              style={{ marginLeft: "8px" }}
            >
              Translate
            </button>
          )}
          {transLoading && (
            <span
              className="ai-panel-muted"
              style={{
                marginLeft: "8px",
                fontWeight: "normal",
                fontSize: "12px",
              }}
            >
              Translating...
            </span>
          )}
        </div>
        {transError && (
          <div
            className="ai-panel-error"
            style={{ fontSize: "12px", marginBottom: "8px" }}
          >
            {transError}
          </div>
        )}
        {transResult && (
          <div className="detail-translation">
            <div className="detail-translate-field">
              <div className="detail-translate-label">Title</div>
              <div
                className="detail-translate-text"
                dangerouslySetInnerHTML={md(transResult.title)}
              />
              <div
                className="detail-translate-label"
                style={{ marginTop: "8px" }}
              >
                Abstract
              </div>
              <div
                className="detail-translate-text"
                dangerouslySetInnerHTML={md(transResult.abstract)}
              />
            </div>
            <button
              className="btn btn-small"
              onClick={handleTranslate}
              disabled={transLoading}
              style={{ marginTop: "8px" }}
            >
              {transLoading ? "Translating..." : "Re-translate"}
            </button>
          </div>
        )}
      </div>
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

  const tabs = [
    { id: "info", label: "Info", content: infoContent },
    { id: "summary", label: "Summary", content: summaryContent },
    ...(hasPdf
      ? [
          {
            id: "read",
            label: "Read",
            content: (
              <PdfViewer
                url={attachmentUrl(paper.key, bodyAttachment!.name)}
                filename={bodyAttachment!.name}
                paperKey={paper.key}
              />
            ),
          },
        ]
      : []),
    { id: "bibtex", label: "BibTeX", content: bibtexContent },
    { id: "ai", label: "AI", content: <AiPanel paper={paper} /> },
  ];

  return (
    <div className="paper-detail">
      {/* Toolbar */}
      <div className="detail-toolbar">
        <div className="detail-toolbar-left">
          {view === "library" && (
            <>
              <button
                className="btn btn-primary"
                onClick={startDownload}
                disabled={dlLoading || polling}
              >
                {dlLoading
                  ? "Checking..."
                  : polling
                    ? "Authenticating..."
                    : hasPdf
                      ? "Re-download PDF"
                      : "Download PDF"}
              </button>
              {hasPdf && (
                <button
                  className="btn btn-secondary"
                  onClick={handleShowPdfFile}
                  title="Open the folder containing this PDF in your file manager"
                >
                  Show PDF file
                </button>
              )}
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
                style={{ display: "none" }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setUploadFile(file);
                    setUploadDisplayName(file.name.replace(/\.[^.]+$/, ""));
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
              {/* Star button */}
              <button
                className={`star-btn ${paper.star ? "starred" : ""}`}
                style={
                  paper.star
                    ? { color: getStarDef(paper.star).color }
                    : undefined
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
                      const lastClick =
                        lastStarClickRef.current[paper.key] || 0;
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
              {/* Labels button + popover */}
              <div className="label-toolbar-wrap">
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
            </>
          )}
        </div>
        <div className="detail-toolbar-right">
          {view === "library" && onTrash && (
            <button className="btn btn-danger" onClick={onTrash}>
              Move to trash
            </button>
          )}
          {view === "trash" && (
            <>
              {onRestore && (
                <button className="btn btn-secondary" onClick={onRestore}>
                  Restore
                </button>
              )}
              {onDeleteForever && (
                <button className="btn btn-danger" onClick={onDeleteForever}>
                  Delete forever
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Label tags row (below toolbar) */}
      {view === "library" &&
        (paper?.labels?.filter((l) => l !== "starred").length ?? 0) > 0 && (
          <div className="detail-label-tags-row">
            {(paper?.labels ?? [])
              .filter((lbl) => lbl !== "starred")
              .map((lbl) => (
                <span key={lbl} className={`label-tag ${labelColorClass(lbl)}`}>
                  {lbl}
                </span>
              ))}
          </div>
        )}

      {/* Download status */}
      {dlState && (
        <div className={`detail-alert detail-alert--${dlState.status}`}>
          <p>{dlState.message}</p>
          {dlState.status === "ok" && dlState.files.length > 0 && (
            <ul className="detail-alert-files">
              {dlState.files.map((f) => (
                <li key={f.name}>
                  <a
                    href={attachmentUrl(paper.key, f.name)}
                    target="_blank"
                    rel="noopener noreferrer"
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
                A popup has been opened for you to sign in at{" "}
                <strong>{dlState.auth_url.label}</strong>. After logging in, the
                download will retry automatically.
              </p>
              <p className="detail-auth-hint">
                If the popup was blocked,{" "}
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
          <div className="path-dialog" onClick={(e) => e.stopPropagation()}>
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

      {/* Copied toast */}
      {copied && <div className="copy-toast">Copied!</div>}

      {uploadDialog}

      <Tabs
        tabs={tabs}
        defaultTab={hasPdf ? "read" : "info"}
        keepMounted
        key={paper.key}
      />
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
