import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxRule } from "../types";
import {
  inboxFetch,
  inboxFetchProgress,
  inboxFetchCleanup,
  setPubmedDataDir,
} from "../api";
import "./FetchDialog.css";

interface Props {
  rules: InboxRule[];
  pubmedDataDir: string;
  onClose: () => void;
  onDone: () => void;
}

export default function FetchDialog({
  rules,
  pubmedDataDir,
  onClose,
  onDone,
}: Props) {
  // Config
  const [dataDir, setDataDir] = useState(pubmedDataDir);
  const [dataDirError, setDataDirError] = useState<string | null>(null);

  // Date range — default 1 day
  const [sinceDays, setSinceDays] = useState<number | null>(1);

  // Rule selection
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<number> | null>(
    null,
  );

  // Progress
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">(
    "idle",
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [totalArticles, setTotalArticles] = useState(0);
  const [matched, setMatched] = useState(0);
  const [skippedFiles, setSkippedFiles] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const logsEndRef = useRef<HTMLDivElement>(null);
  const logsContainerRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const userScrolledUp = useRef(false);

  // Auto-scroll logs only if user hasn't manually scrolled up
  useEffect(() => {
    if (!userScrolledUp.current && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  const handleLogScroll = () => {
    const el = logsContainerRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    userScrolledUp.current = !atBottom;
  };

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const pollProgress = useCallback(
    async (id: string) => {
      try {
        const progress = await inboxFetchProgress(id);
        setLogs(progress.logs);
        setTotalArticles(progress.total_articles);
        setMatched(progress.matched);
        setSkippedFiles(progress.skipped_files);

        if (progress.status === "done") {
          stopPolling();
          setStatus("done");
        } else if (progress.status === "error") {
          stopPolling();
          setStatus("error");
          setErrorMsg(progress.error || "Unknown error");
        }
      } catch (err) {
        // ignore transient errors
      }
    },
    [stopPolling],
  );

  const handleStart = async () => {
    if (!dataDir.trim()) {
      setDataDirError("PubMed data directory is required");
      return;
    }
    setDataDirError(null);
    setStatus("running");
    setLogs([]);
    setTotalArticles(0);
    setMatched(0);
    setSkippedFiles(0);
    setErrorMsg(null);

    // Persist the directory to config so the backend can find it
    try {
      await setPubmedDataDir(dataDir.trim());
    } catch {
      // non-fatal — the fetch may still work if the dir was previously saved
    }

    try {
      const result = await inboxFetch({
        since_days: sinceDays,
        rule_ids:
          selectedRuleIds !== null && selectedRuleIds.size > 0
            ? Array.from(selectedRuleIds)
            : undefined,
      });

      setTaskId(result.task_id);

      // Start polling
      pollRef.current = setInterval(() => {
        pollProgress(result.task_id);
      }, 1000);

      // Do an immediate poll
      pollProgress(result.task_id);
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : "Failed to start fetch");
    }
  };

  const handleClose = async () => {
    if (taskId && (status === "done" || status === "error")) {
      try {
        await inboxFetchCleanup(taskId);
      } catch {
        // ignore
      }
    }
    if (status === "done") {
      onDone();
    }
    onClose();
  };

  const toggleAllRules = () => {
    if (selectedRuleIds === null || selectedRuleIds.size < rules.length) {
      setSelectedRuleIds(new Set(rules.map((r) => r.id)));
    } else {
      setSelectedRuleIds(new Set());
    }
  };

  const toggleRule = (id: number) => {
    setSelectedRuleIds((prev) => {
      const next = new Set(prev ?? rules.map((r) => r.id));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const canClose = status === "done" || status === "error";

  return (
    <div
      className="fetch-dialog-overlay"
      onClick={canClose ? handleClose : undefined}
    >
      <div
        className="fetch-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ width: status !== "idle" ? "700px" : "550px" }}
      >
        <div className="fetch-dialog-header">
          <h2>Fetch PubMed Papers</h2>
          {canClose && (
            <button className="fetch-dialog-close" onClick={handleClose}>
              &times;
            </button>
          )}
        </div>

        {status === "idle" && (
          <div className="fetch-dialog-body">
            {/* PubMed Data Directory */}
            <div className="fetch-form-group">
              <label className="fetch-form-label">PubMed Data Directory</label>
              <input
                type="text"
                className="form-input"
                value={dataDir}
                onChange={(e) => setDataDir(e.target.value)}
                placeholder="/path/to/pubmed"
              />
              {dataDirError && (
                <div className="error-message" style={{ marginTop: "0.25rem" }}>
                  {dataDirError}
                </div>
              )}
            </div>

            {/* Date Range */}
            <div className="fetch-form-group">
              <label className="fetch-form-label">Date Range</label>
              <div className="fetch-date-options">
                {[
                  { label: "Last 1 day", value: 1 },
                  { label: "Last 3 days", value: 3 },
                  { label: "Last 7 days", value: 7 },
                  { label: "Last 14 days", value: 14 },
                  { label: "Last 30 days", value: 30 },
                  { label: "All time", value: null },
                ].map((opt) => (
                  <button
                    key={String(opt.value)}
                    className={`fetch-chip ${sinceDays === opt.value ? "fetch-chip-active" : ""}`}
                    onClick={() => setSinceDays(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Rules Selection */}
            <div className="fetch-form-group">
              <label className="fetch-form-label">
                Rules
                <span className="fetch-rule-count">
                  (
                  {selectedRuleIds === null ||
                  selectedRuleIds.size === rules.length
                    ? "All"
                    : `${selectedRuleIds.size}/${rules.length}`}
                  )
                </span>
              </label>
              <div className="fetch-rules-list">
                <label className="fetch-rule-checkbox fetch-rule-all">
                  <input
                    type="checkbox"
                    checked={
                      selectedRuleIds === null ||
                      selectedRuleIds.size === rules.length
                    }
                    onChange={toggleAllRules}
                  />
                  <span>Select All</span>
                </label>
                {rules.map((rule) => (
                  <label key={rule.id} className="fetch-rule-checkbox">
                    <input
                      type="checkbox"
                      checked={
                        selectedRuleIds === null || selectedRuleIds.has(rule.id)
                      }
                      onChange={() => toggleRule(rule.id)}
                    />
                    <span className="fetch-rule-type">{rule.type}</span>
                    <span className="fetch-rule-value">{rule.value}</span>
                    {rule.label_name && (
                      <span className="fetch-rule-label">
                        {rule.label_name}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {status !== "idle" && (
          <div className="fetch-dialog-body">
            {/* Progress summary */}
            <div className="fetch-progress-summary">
              <div className="fetch-progress-status">
                {status === "running" && <span className="fetch-spinner" />}
                {status === "done" && (
                  <span className="fetch-status-icon fetch-status-done">
                    &#10003;
                  </span>
                )}
                {status === "error" && (
                  <span className="fetch-status-icon fetch-status-error">
                    &#10007;
                  </span>
                )}
                <span>
                  {status === "running" && "Scanning..."}
                  {status === "done" && "Scan complete"}
                  {status === "error" && "Scan failed"}
                </span>
              </div>
              <div className="fetch-progress-stats">
                {totalArticles > 0 && (
                  <span>Articles scanned: {totalArticles}</span>
                )}
                {matched > 0 && <span>Matched: {matched}</span>}
                {skippedFiles > 0 && <span>Skipped files: {skippedFiles}</span>}
              </div>
            </div>

            {/* Error */}
            {errorMsg && (
              <div className="error-message" style={{ marginBottom: "0.5rem" }}>
                {errorMsg}
              </div>
            )}

            {/* Logs */}
            <div
              className="fetch-logs"
              ref={logsContainerRef}
              onScroll={handleLogScroll}
            >
              {logs.map((line, i) => (
                <div key={i} className="fetch-log-line">
                  {line}
                </div>
              ))}
              <div ref={logsEndRef} />
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="fetch-dialog-footer">
          {status === "idle" && (
            <>
              <button className="btn btn-outline" onClick={onClose}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleStart}>
                Start Fetch
              </button>
            </>
          )}
          {status === "running" && (
            <span className="fetch-running-hint">
              Processing... Please wait until completed.
            </span>
          )}
          {canClose && (
            <button className="btn btn-primary" onClick={handleClose}>
              {status === "done" ? "Done" : "Close"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
