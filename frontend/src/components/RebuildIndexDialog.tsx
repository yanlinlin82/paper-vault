import { useEffect, useRef, useState } from "react";
import type { ReindexProgress } from "../api";

interface Props {
  progress: ReindexProgress | null;
  onClose: () => void;
}

export default function RebuildIndexDialog({ progress, onClose }: Props) {
  const [elapsed, setElapsed] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Tick the elapsed timer while building
  useEffect(() => {
    if (progress?.status === "building") {
      setElapsed(progress.elapsed);
      intervalRef.current = setInterval(() => {
        setElapsed((v) => v + 1);
      }, 1000);
    } else {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [progress?.status, progress?.elapsed]);

  const formatTime = (s: number) => {
    const totalSeconds = Math.round(s);
    if (totalSeconds < 60) {
      return `${totalSeconds} s`;
    }
    const m = Math.floor(totalSeconds / 60);
    const sec = totalSeconds % 60;
    return `${m} m ${sec} s`;
  };

  const isBuilding = progress?.status === "building";
  const isStarting =
    isBuilding && (progress.total === 0 || progress.total === null);
  const isIndexing = isBuilding && !isStarting;
  const isError = progress?.status === "error";
  const isReady = progress?.status === "ready";
  const showClose = isReady || isError;

  return (
    <div className="dialog-overlay">
      <div className="dialog rebuild-dialog">
        <div className="dialog-header">
          <h2>Rebuilding Search Index</h2>
        </div>
        <div className="dialog-body">
          {isStarting && (
            <>
              <div className="rebuild-dialog-progress-text">Starting...</div>
              <div className="rebuild-dialog-track">
                <div className="rebuild-dialog-fill" style={{ width: "0%" }} />
              </div>
              <div className="rebuild-dialog-info">
                <span className="rebuild-dialog-phase">Preparing...</span>
                <span className="rebuild-dialog-elapsed">
                  Elapsed: {formatTime(elapsed)}
                </span>
              </div>
            </>
          )}
          {isIndexing && (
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
                  {progress.phase || "Indexing..."}
                </span>
                <span className="rebuild-dialog-elapsed">
                  Elapsed: {formatTime(elapsed)}
                </span>
              </div>
            </>
          )}
          {isError && (
            <div className="rebuild-dialog-error">
              <p>Index rebuild failed.</p>
              {progress.error && (
                <p className="rebuild-dialog-error-detail">{progress.error}</p>
              )}
              <p className="rebuild-dialog-hint">
                The app will retry automatically on next restart.
              </p>
            </div>
          )}
          {isReady && (
            <div className="rebuild-dialog-done">
              <p>Index rebuilt successfully.</p>
              <div className="rebuild-dialog-done-stats">
                <span>
                  {progress.total} papers indexed in{" "}
                  {formatTime(progress.elapsed)}
                </span>
              </div>
            </div>
          )}
          {showClose && (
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
