import { useState, useRef, useEffect } from "react";
import type { Paper } from "../types";
import { attachmentUrl, downloadPdf, uploadAttachment } from "../api";
import type { DownloadResult } from "../api";
import PdfViewer from "./PdfViewer";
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (popupRef.current && !popupRef.current.closed)
        popupRef.current.close();
    };
  }, []);

  // Reset download state when switching papers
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

  /* ---- info tab content ---- */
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
  ];

  const infoContent = (
    <div className="detail-info">
      {/* Abstract */}
      {paper.abstract && (
        <div className="detail-section">
          <div className="detail-section-title">Abstract</div>
          <div className="detail-abstract">{paper.abstract}</div>
        </div>
      )}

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

  /* ---- bibtex tab content ---- */
  const bibtexContent = (
    <div className="detail-info">
      <div className="detail-section">
        <div className="detail-section-title">BibTeX</div>
        <pre className="detail-bibtex">{paper.raw_bib}</pre>
      </div>
    </div>
  );

  /* ---- tabs ---- */
  const tabs = [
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
    { id: "info", label: "Info", content: infoContent },
    { id: "bibtex", label: "BibTeX", content: bibtexContent },
  ];

  return (
    <div className="paper-detail">
      {/* Header */}
      <div className="detail-header">
        <div className="detail-title">{paper.title || "(no title)"}</div>
        {paper.author && <div className="detail-authors">{paper.author}</div>}
        {paper.journal && <div className="detail-journal">{paper.journal}</div>}
      </div>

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

      {/* Tabs */}
      <Tabs tabs={tabs} defaultTab={hasPdf ? "read" : "info"} />
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
