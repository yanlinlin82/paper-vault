import { useEffect, useRef, useState } from "react";
import type { CitationRefreshProgress } from "../api";

interface Props {
  progress: CitationRefreshProgress | null;
  /** Start the batch; ``force`` re-fetches papers that already have data. */
  onStart: (force: boolean) => void;
  onCancel: () => void;
  onClose: () => void;
}

function formatTime(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) {
    return `${total} s`;
  }
  const m = Math.floor(total / 60);
  return `${m} m ${total % 60} s`;
}

/**
 * Progress dialog for the library-wide citation refresh.
 *
 * Shows a start screen while idle, a progress bar while building, and a
 * summary (updated / skipped / failed) when finished. Reuses the
 * `rebuild-dialog` styles.
 */
export default function CitationRefreshDialog({
  progress,
  onStart,
  onCancel,
  onClose,
}: Props) {
  const [elapsed, setElapsed] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Tick the elapsed timer while building
  useEffect(() => {
    if (progress?.status === "building") {
      setElapsed(progress.elapsed);
      intervalRef.current = setInterval(() => setElapsed((v) => v + 1), 1000);
    } else {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [progress?.status, progress?.elapsed]);

  const isBuilding = progress?.status === "building";
  const isError = progress?.status === "error";
  const isDone = progress?.status === "ready";
  const isCancelled = isDone && progress?.phase === "cancelled";

  return (
    <div className="dialog-overlay">
      <div className="dialog rebuild-dialog">
        <div className="dialog-header">
          <h2>Refresh Citations</h2>
        </div>
        <div className="dialog-body">
          {!isBuilding && !isError && !isDone && (
            <>
              <p className="rebuild-dialog-phase">
                Fetch references and citations for every paper that has a PMID,
                DOI, or arXiv ID.
              </p>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  width: "100%",
                }}
              >
                <button
                  className="btn btn-primary"
                  onClick={() => onStart(false)}
                >
                  Refresh missing papers
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => onStart(true)}
                >
                  Force re-fetch everything
                </button>
              </div>
              <p className="rebuild-dialog-hint">
                “Refresh missing” skips papers that already have data. A forced
                re-fetch of a large library can take a long time.
              </p>
            </>
          )}

          {isBuilding && (
            <>
              <div className="rebuild-dialog-progress-text">
                {progress.percent.toFixed(1)}% ({progress.current}/
                {progress.total})
              </div>
              <div className="rebuild-dialog-track">
                <div
                  className="rebuild-dialog-fill"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <div className="rebuild-dialog-info">
                <span className="rebuild-dialog-phase">
                  {progress.phase || "Fetching..."}
                </span>
                <span className="rebuild-dialog-elapsed">
                  Elapsed: {formatTime(elapsed)}
                </span>
              </div>
              <div className="rebuild-dialog-done-stats">
                <span>
                  Updated {progress.updated} · Skipped {progress.skipped} ·
                  Failed {progress.failed}
                </span>
              </div>
              <div className="rebuild-dialog-actions">
                <button className="btn btn-secondary" onClick={onCancel}>
                  Cancel
                </button>
              </div>
            </>
          )}

          {isError && (
            <div className="rebuild-dialog-error">
              <p>Citation refresh failed.</p>
              {progress.error && (
                <p className="rebuild-dialog-error-detail">{progress.error}</p>
              )}
            </div>
          )}

          {isDone && (
            <div className="rebuild-dialog-done">
              <p>
                {isCancelled
                  ? "Citation refresh cancelled."
                  : "Citation refresh complete."}
              </p>
              <div className="rebuild-dialog-done-stats">
                <span>
                  Updated {progress.updated} · Skipped {progress.skipped} ·
                  Failed {progress.failed} in {formatTime(progress.elapsed)}
                </span>
              </div>
              {progress.failed > 0 && progress.last_error && (
                <p className="rebuild-dialog-hint">
                  Last error: {progress.last_error}
                </p>
              )}
            </div>
          )}

          {(isDone || isError) && (
            <div className="rebuild-dialog-actions">
              <button className="btn btn-primary" onClick={onClose}>
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
