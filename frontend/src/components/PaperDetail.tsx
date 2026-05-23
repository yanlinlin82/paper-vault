import { useState, useRef, useEffect, useCallback } from "react";
import { marked } from "marked";
import type { Paper } from "../types";
import {
  attachmentUrl,
  downloadPdf,
  uploadAttachment,
  fetchLabels,
  createLabel,
  addPaperLabel,
  removePaperLabel,
  fetchConfig,
  translatePaper,
  fetchAiData,
} from "../api";
import type { DownloadResult } from "../api";
import type { LabelInfo } from "../types";
import { labelColorClass } from "../labelColors";
import AiPanel from "./AiPanel";
import PdfViewer from "./PdfViewer";

function md(text: string): { __html: string } {
  return { __html: marked.parse(text, { async: false }) as string };
}
import Tabs from "./Tabs";

interface Props {
  paper: Paper | null;
  view: "library" | "trash";
  onTrash?: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
  onRefresh: () => void;
}

export default function PaperDetail({
  paper,
  view,
  onTrash,
  onRestore,
  onDeleteForever,
  onRefresh,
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
    const att = paper?.attachments?.find((a) =>
      a.name.toLowerCase().endsWith(".pdf"),
    );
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

      // Web/Docker: show the host-side path as a tooltip
      if (!config.localDataDirHost) return;
      const filePath = `${config.localDataDirHost}/papers/${paper!.key}/attachments/${att.name}`;
      setShowPdfPath(filePath);
      navigator.clipboard.writeText(filePath).catch(() => {});
      setTimeout(() => setShowPdfPath(null), 15000);
    } catch (e: unknown) {
      console.error("Failed to get attachment path:", e);
    }
  }, [paper?.key]);

  // Apply all pending changes at once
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

  const pdfAttachment = paper.attachments.find((a) =>
    a.name.toLowerCase().endsWith(".pdf"),
  );
  const hasPdf = !!pdfAttachment;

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

  /* ---- upload ---- */
  const handleFilePick = () => fileInputRef.current?.click();

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      await uploadAttachment(paper.key, file);
      onRefresh();
      setDlState(null);
    } catch (err: unknown) {
      alert(
        `Upload failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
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
              <li key={a.name}>
                <a
                  href={attachmentUrl(paper.key, a.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {a.name}
                  <span className="file-size">({formatSize(a.size)})</span>
                </a>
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
                url={attachmentUrl(paper.key, pdfAttachment!.name)}
                filename={pdfAttachment!.name}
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
              <button className="btn btn-secondary" onClick={handleFilePick}>
                {uploading ? "Uploading..." : "Upload PDF"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.gif,.zip"
                style={{ display: "none" }}
                onChange={handleFileUpload}
              />
              {polling && (
                <button className="btn btn-small" onClick={stopPolling}>
                  Cancel
                </button>
              )}
              {/* Star button */}
              <button
                className={`star-btn ${paper.labels.includes("starred") ? "starred" : ""}`}
                title={paper.labels.includes("starred") ? "Unstar" : "Star"}
                onClick={async () => {
                  try {
                    if (paper.labels.includes("starred")) {
                      await removePaperLabel(paper.key, "starred");
                    } else {
                      await addPaperLabel(paper.key, "starred");
                    }
                    onRefresh();
                  } catch {}
                }}
              >
                {paper.labels.includes("starred") ? "\u2605" : "\u2606"}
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
      {view === "library" && (paper?.labels?.length ?? 0) > 0 && (
        <div className="detail-label-tags-row">
          {(paper?.labels ?? []).map((lbl) => (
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

      {/* Show PDF file path hint */}
      {showPdfPath && (
        <div className="detail-alert detail-alert--path">
          <p className="detail-path-header">PDF file location:</p>
          <code className="file-path-code">{showPdfPath}</code>
        </div>
      )}

      {/* Tabs */}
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
