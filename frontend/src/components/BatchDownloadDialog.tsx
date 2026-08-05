import { useState, useEffect, useRef } from "react";
import { batchDownloadPdfs, saveDownloadCookies } from "../api";

interface PaperStatus {
  key: string;
  title?: string;
  status: "pending" | "downloading" | "ok" | "auth_required" | "error";
  message?: string;
  authUrl?: string;
}

interface Props {
  keys: string[];
  titleMap: Map<string, string>;
  onDone: () => void;
  onClose: () => void;
}

type DownloadOutcome =
  | { status: "ok" | "error" }
  | { status: "auth_required"; authUrl?: string };

export default function BatchDownloadDialog({
  keys,
  titleMap,
  onDone,
  onClose,
}: Props) {
  const [papers, setPapers] = useState<PaperStatus[]>(() =>
    keys.map((k) => ({
      key: k,
      title: titleMap.get(k),
      status: "pending" as const,
    })),
  );
  const [running, setRunning] = useState(true);
  const cancelledRef = useRef(false);
  const idxRef = useRef(0);
  // Keys for which the sign-in window has already been opened automatically
  // (each paper is auto-verified at most once to avoid endless popups).
  const authTriedRef = useRef<Set<string>>(new Set());

  const completedCount = papers.filter(
    (p) =>
      p.status === "ok" || p.status === "auth_required" || p.status === "error",
  ).length;

  /**
   * Open the in-app sign-in window and store its session cookies for the
   * downloader. Returns true if cookies were captured (retry is worthwhile).
   */
  const authenticate = async (authUrl: string): Promise<boolean> => {
    if (!window.electronAPI?.openAuthWindow) return false;
    try {
      const cookies = await window.electronAPI.openAuthWindow(authUrl);
      if (cookies.length > 0) {
        try {
          await saveDownloadCookies(authUrl, cookies);
        } catch {
          // Best-effort: still retry even if cookie storage failed.
        }
        return true;
      }
    } catch (err) {
      console.error("Auth flow failed:", err);
    }
    return false;
  };

  /** Download one paper and record the outcome in the list. */
  const runDownload = async (i: number): Promise<DownloadOutcome> => {
    const key = keys[i];
    try {
      const results = await batchDownloadPdfs([key]);
      const result = results[key];
      if (result && result.status === "ok") {
        setPapers((prev) => {
          const next = [...prev];
          next[i] = { ...next[i], status: "ok", message: result.message };
          return next;
        });
        return { status: "ok" };
      }
      if (result && result.status === "auth_required") {
        const authUrl = result.auth_url?.url;
        setPapers((prev) => {
          const next = [...prev];
          next[i] = {
            ...next[i],
            status: "auth_required",
            message: result.message,
            authUrl: authUrl ?? next[i].authUrl,
          };
          return next;
        });
        return { status: "auth_required", authUrl };
      }
      const msg = result
        ? result.errors?.join("; ") || result.message
        : "No result returned";
      setPapers((prev) => {
        const next = [...prev];
        next[i] = { ...next[i], status: "error", message: msg };
        return next;
      });
      return { status: "error" };
    } catch (err) {
      setPapers((prev) => {
        const next = [...prev];
        next[i] = {
          ...next[i],
          status: "error",
          message: err instanceof Error ? err.message : String(err),
        };
        return next;
      });
      return { status: "error" };
    }
  };

  // Process one paper at a time by index, no retry on failure
  useEffect(() => {
    if (keys.length === 0) {
      setRunning(false);
      return;
    }

    let cancelled = false;

    const processOne = async (i: number) => {
      if (cancelled || cancelledRef.current || i >= keys.length) {
        if (!cancelled && !cancelledRef.current) setRunning(false);
        return;
      }

      const key = keys[i];

      // Mark as downloading
      setPapers((prev) => {
        const next = [...prev];
        next[i] = { ...next[i], status: "downloading" };
        return next;
      });

      const outcome = await runDownload(i);

      if (
        outcome.status === "auth_required" &&
        outcome.authUrl &&
        !authTriedRef.current.has(key)
      ) {
        // Open the sign-in window once for this paper; if the user signs
        // in, retry the download with the captured cookies.
        authTriedRef.current.add(key);
        const retry = await authenticate(outcome.authUrl);
        if (retry && !cancelled && !cancelledRef.current) {
          processOne(i); // retry the same paper
          return;
        }
      }

      // Move to next after a short delay (not a retry — always advances)
      if (!cancelled && !cancelledRef.current) {
        idxRef.current = i + 1;
        setTimeout(() => processOne(i + 1), 300);
      }
    };

    processOne(0);

    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // ^ intentionally runs only on mount; index ref avoids stale closure issues

  /** Manually re-run the sign-in flow for a single paper. */
  const handleVerify = async (i: number) => {
    const p = papers[i];
    if (!p.authUrl) return;
    setPapers((prev) => {
      const next = [...prev];
      next[i] = { ...next[i], status: "downloading" };
      return next;
    });
    const retry = await authenticate(p.authUrl);
    if (retry) {
      await runDownload(i);
    } else {
      setPapers((prev) => {
        const next = [...prev];
        next[i] = { ...next[i], status: "auth_required" };
        return next;
      });
    }
  };

  // Close on Escape when done
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [running, onClose]);

  const handleClose = () => {
    cancelledRef.current = true;
    setRunning(false);
    onClose();
  };

  const handleDone = () => {
    onDone();
  };

  const statusIcon = (status: PaperStatus["status"]) => {
    switch (status) {
      case "pending":
        return <span className="bdl-status-pending" />;
      case "downloading":
        return <span className="bdl-status-downloading spinner" />;
      case "ok":
        return <span className="bdl-status-ok" title="Succeeded" />;
      case "auth_required":
        return (
          <span
            className="bdl-status-auth"
            title="Browser verification required"
          />
        );
      case "error":
        return <span className="bdl-status-error" title="Failed" />;
    }
  };

  const statusLabel = (status: PaperStatus["status"]) => {
    switch (status) {
      case "pending":
        return "Pending";
      case "downloading":
        return "Downloading...";
      case "ok":
        return "Succeeded";
      case "auth_required":
        return "Auth required";
      case "error":
        return "Failed";
    }
  };

  const okCount = papers.filter((p) => p.status === "ok").length;
  const authCount = papers.filter((p) => p.status === "auth_required").length;
  const errCount = papers.filter((p) => p.status === "error").length;

  return (
    <div className="dialog-overlay" onClick={running ? undefined : handleDone}>
      <div
        className="dialog batch-download-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>Fetch Full Text</h2>
          <button className="dialog-close" onClick={handleClose}>
            &times;
          </button>
        </div>

        <div className="dialog-body">
          {/* Progress bar */}
          <div className="bdl-progress-bar-track">
            <div
              className="bdl-progress-bar-fill"
              style={{ width: `${(completedCount / keys.length) * 100}%` }}
            />
          </div>

          {/* Summary */}
          <div className="bdl-summary">
            <span>
              {completedCount} of {keys.length} completed
            </span>
            {!running && completedCount === keys.length && (
              <span className="bdl-summary-results">
                {okCount > 0 && (
                  <span className="bdl-summary-ok">{okCount} succeeded</span>
                )}
                {authCount > 0 && (
                  <span className="bdl-summary-auth">
                    {authCount} need verification
                  </span>
                )}
                {errCount > 0 && (
                  <span className="bdl-summary-error">{errCount} failed</span>
                )}
              </span>
            )}
          </div>

          {/* Per-paper list */}
          <div className="bdl-paper-list">
            {papers.map((p, index) => (
              <div
                key={p.key}
                className={`bdl-paper-row bdl-paper-row--${p.status}`}
              >
                <div className="bdl-paper-row-icon">{statusIcon(p.status)}</div>
                <div className="bdl-paper-row-info">
                  <div className="bdl-paper-row-title">{p.title || p.key}</div>
                  <div className="bdl-paper-row-status">
                    {statusLabel(p.status)}
                  </div>
                  {p.message &&
                    (p.status === "error" || p.status === "auth_required") && (
                      <div className="bdl-paper-row-detail">{p.message}</div>
                    )}
                </div>
                {p.status === "auth_required" && p.authUrl && (
                  <button
                    className="btn btn-small"
                    onClick={() => handleVerify(index)}
                    title="Open the sign-in window and retry"
                  >
                    Verify
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="dialog-actions">
          {running ? (
            <button className="btn btn-small btn-cancel" onClick={handleClose}>
              Cancel
            </button>
          ) : (
            <button className="btn btn-small btn-primary" onClick={handleDone}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
