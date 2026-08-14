import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxRule } from "../types";
import {
  inboxFetch,
  inboxFetchProgress,
  inboxFetchCancel,
  inboxFetchCleanup,
  setPubmedDataDir,
  setInboxMaxAge,
} from "../api";
import "./FetchDialog.css";

interface Props {
  rules: InboxRule[];
  pubmedDataDir: string;
  canOpenFolder: boolean;
  initialMaxAgeYears?: number;
  onMaxAgeYearsChange?: (years: number) => void;
  onClose: () => void;
  onDone: () => void;
}

type DateMode = "last" | "range";

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function daysAgoDate(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

const QUICK_OPTIONS = [
  { label: "1 day", value: 1 },
  { label: "3 days", value: 3 },
  { label: "7 days", value: 7 },
  { label: "14 days", value: 14 },
  { label: "30 days", value: 30 },
  { label: "All", value: null },
] as const;

export default function FetchDialog({
  rules,
  pubmedDataDir,
  canOpenFolder,
  initialMaxAgeYears = 3,
  onMaxAgeYearsChange,
  onClose,
  onDone,
}: Props) {
  // Config
  const [dataDir, setDataDir] = useState(pubmedDataDir);
  const [dataDirError, setDataDirError] = useState<string | null>(null);

  // Max paper age (years) gate: papers older than this are not recommended
  const [maxAgeYears, setMaxAgeYears] = useState(initialMaxAgeYears);

  // Date mode & range
  const [dateMode, setDateMode] = useState<DateMode>("last");
  const [sinceDays, setSinceDays] = useState<number | null>(1);
  const [customDays, setCustomDays] = useState("");
  const [showCustomInput, setShowCustomInput] = useState(false);

  // Custom range: days-ago inputs synced with date inputs
  const [rangeFromDays, setRangeFromDays] = useState(30);
  const [rangeToDays, setRangeToDays] = useState(0);
  const [rangeFromDate, setRangeFromDate] = useState(() =>
    formatDate(daysAgoDate(30)),
  );
  const [rangeToDate, setRangeToDate] = useState(() => formatDate(new Date()));

  const customInputRef = useRef<HTMLInputElement>(null);

  // Rule selection
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<number> | null>(
    null,
  );

  // Force re-scan (ignore existing scan records)
  const [forceRescan, setForceRescan] = useState(false);

  // Progress
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState<
    "idle" | "running" | "cancelling" | "done" | "error"
  >("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [totalArticles, setTotalArticles] = useState(0);
  const [matched, setMatched] = useState(0);
  const [skippedFiles, setSkippedFiles] = useState(0);
  const [skippedInLibrary, setSkippedInLibrary] = useState(0);
  const [skippedExcluded, setSkippedExcluded] = useState(0);
  const [skippedOld, setSkippedOld] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const logsEndRef = useRef<HTMLDivElement>(null);
  const logsContainerRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const userScrolledUp = useRef(false);
  const isCancellingRef = useRef(false);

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
        setSkippedInLibrary(progress.skipped_in_library ?? 0);
        setSkippedExcluded(progress.skipped_excluded ?? 0);
        setSkippedOld(progress.skipped_old ?? 0);

        if (progress.status === "done") {
          stopPolling();
          setStatus("done");
        } else if (progress.status === "cancelled") {
          stopPolling();
          isCancellingRef.current = false;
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

  const handleOpenDir = async () => {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openFolderDialog) {
      const dir = await electronAPI.openFolderDialog(dataDir || undefined);
      if (dir) {
        setDataDir(dir);
        setDataDirError(null);
      }
    }
  };

  const handleHiddenDirPicker = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      // webkitRelativePath gives us the full relative path; extract the root
      const path = files[0].webkitRelativePath;
      const root = path.split("/")[0];
      // Use the full path via the first file's path
      // For webkitdirectory, we need a different approach - use the path property
      setDataDir(root);
      setDataDirError(null);
    }
    // Reset so re-selecting the same dir triggers onChange
    e.target.value = "";
  };

  const handleStart = async () => {
    if (!dataDir.trim()) {
      setDataDirError("PubMed data directory is required");
      return;
    }
    setDataDirError(null);
    setStatus("running");
    isCancellingRef.current = false;
    setLogs([]);
    setTotalArticles(0);
    setMatched(0);
    setSkippedFiles(0);
    setSkippedInLibrary(0);
    setSkippedExcluded(0);
    setSkippedOld(0);
    setErrorMsg(null);

    // Persist the directory to config so the backend can find it
    try {
      await setPubmedDataDir(dataDir.trim());
    } catch {
      // non-fatal
    }

    // Persist the max paper age gate to config
    try {
      await setInboxMaxAge(maxAgeYears);
      onMaxAgeYearsChange?.(maxAgeYears);
    } catch {
      // non-fatal
    }

    try {
      const result = await inboxFetch({
        since_days:
          dateMode === "last"
            ? showCustomInput
              ? customDays
                ? Number(customDays)
                : null
              : sinceDays
            : null,
        date_from: dateMode === "range" ? rangeFromDate || null : null,
        date_to: dateMode === "range" ? rangeToDate || null : null,
        rule_ids:
          selectedRuleIds !== null && selectedRuleIds.size > 0
            ? Array.from(selectedRuleIds)
            : undefined,
        force_rescan: forceRescan,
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

  const handleCancel = async () => {
    if (!taskId) return;
    isCancellingRef.current = true;
    setStatus("cancelling");
    try {
      await inboxFetchCancel(taskId);
    } catch {
      // ignore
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

  // Sync days -> dates for custom range
  const handleRangeFromDaysChange = (val: string) => {
    const n = parseInt(val, 10);
    if (!isNaN(n) && n >= 0) {
      setRangeFromDays(n);
      setRangeFromDate(formatDate(daysAgoDate(n)));
    } else if (val === "") {
      setRangeFromDays(0);
      setRangeFromDate(formatDate(new Date()));
    }
  };

  const handleRangeToDaysChange = (val: string) => {
    const n = parseInt(val, 10);
    if (!isNaN(n) && n >= 0) {
      setRangeToDays(n);
      setRangeToDate(formatDate(daysAgoDate(n)));
    } else if (val === "") {
      setRangeToDays(0);
      setRangeToDate(formatDate(new Date()));
    }
  };

  // Sync dates -> days for custom range
  const handleRangeFromDateChange = (val: string) => {
    setRangeFromDate(val);
    if (val) {
      const diff = Math.round(
        (Date.now() - new Date(val).getTime()) / (1000 * 60 * 60 * 24),
      );
      setRangeFromDays(Math.max(0, diff));
    }
  };

  const handleRangeToDateChange = (val: string) => {
    setRangeToDate(val);
    if (val) {
      const diff = Math.round(
        (Date.now() - new Date(val).getTime()) / (1000 * 60 * 60 * 24),
      );
      setRangeToDays(Math.max(0, diff));
    }
  };

  const handleChipClick = (value: number | null) => {
    setSinceDays(value);
    setShowCustomInput(false);
    // Fill the custom input with the quick value, so the user can see/adjust it
    setCustomDays(value !== null ? String(value) : "");
  };

  const handleCustomDaysChange = (val: string) => {
    setCustomDays(val);
    // Auto-switch to Custom mode when the user types
    if (!showCustomInput) {
      setShowCustomInput(true);
      setSinceDays(null);
    }
  };

  const handleCustomInputFocus = () => {
    if (!showCustomInput) {
      setShowCustomInput(true);
      setSinceDays(null);
    }
  };

  const handleCustomClick = () => {
    setShowCustomInput(true);
    setSinceDays(null);
    customInputRef.current?.focus();
  };

  return (
    <div
      className="fetch-dialog-overlay"
      onClick={canClose ? handleClose : undefined}
    >
      <div
        className="fetch-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ width: status !== "idle" ? "700px" : "620px" }}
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
              <span className="fetch-form-label-hint">
                Select the directory containing PubMed XML files downloaded from{" "}
                <a
                  href="https://pubmed.ncbi.nlm.nih.gov/download/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  PubMed Data
                </a>
                . This should contain <code>baseline/</code> and{" "}
                <code>updatefiles/</code> subdirectories.
              </span>
              <div className="fetch-dir-row">
                <input
                  type="text"
                  className="form-input"
                  value={dataDir}
                  onChange={(e) => {
                    setDataDir(e.target.value);
                    setDataDirError(null);
                  }}
                  placeholder="/path/to/pubmed"
                />
                {canOpenFolder ? (
                  <button
                    type="button"
                    className="fetch-dir-btn"
                    onClick={handleOpenDir}
                  >
                    Open...
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="fetch-dir-btn"
                      onClick={() =>
                        document.getElementById("pubmed-dir-picker")?.click()
                      }
                    >
                      Browse...
                    </button>
                    <input
                      id="pubmed-dir-picker"
                      type="file"
                      style={{ display: "none" }}
                      // @ts-ignore - webkitdirectory is a non-standard attribute
                      webkitdirectory=""
                      onChange={handleHiddenDirPicker}
                    />
                  </>
                )}
              </div>
              {dataDirError && (
                <div className="error-message" style={{ marginTop: "0.25rem" }}>
                  {dataDirError}
                </div>
              )}
            </div>

            {/* Date Range */}
            <div className="fetch-form-group">
              <label className="fetch-form-label">Date Range</label>

              {/* Mode switcher */}
              <div className="fetch-date-mode-switcher">
                <button
                  className={`fetch-chip ${dateMode === "last" ? "fetch-chip-active" : ""}`}
                  onClick={() => setDateMode("last")}
                >
                  Last N days
                </button>
                <button
                  className={`fetch-chip ${dateMode === "range" ? "fetch-chip-active" : ""}`}
                  onClick={() => setDateMode("range")}
                >
                  Custom range
                </button>
              </div>

              {dateMode === "last" ? (
                <div className="fetch-date-options">
                  {QUICK_OPTIONS.map((opt) => (
                    <button
                      key={String(opt.value)}
                      className={`fetch-chip ${!showCustomInput && sinceDays === opt.value ? "fetch-chip-active" : ""}`}
                      onClick={() => handleChipClick(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <button
                    className={`fetch-chip ${showCustomInput ? "fetch-chip-active" : ""}`}
                    onClick={handleCustomClick}
                  >
                    Custom
                  </button>
                  <div className="fetch-last-custom-row">
                    <span className="fetch-last-custom-label">Past</span>
                    <input
                      ref={customInputRef}
                      type="number"
                      className="form-input fetch-last-custom-input"
                      min={1}
                      placeholder="30"
                      value={customDays}
                      onChange={(e) => handleCustomDaysChange(e.target.value)}
                      onFocus={handleCustomInputFocus}
                    />
                    <span className="fetch-last-custom-suffix">days</span>
                  </div>
                </div>
              ) : (
                <div className="fetch-date-range">
                  <div className="fetch-date-range-row">
                    <span className="fetch-range-label">From</span>
                    <div className="fetch-range-days-group">
                      <input
                        type="number"
                        className="form-input fetch-range-days-input"
                        min={0}
                        value={rangeFromDays}
                        onChange={(e) =>
                          handleRangeFromDaysChange(e.target.value)
                        }
                      />
                      <span className="fetch-range-days-suffix">days ago</span>
                    </div>
                    <div className="fetch-range-date-wrap">
                      <input
                        type="date"
                        className="form-input fetch-range-date-input"
                        value={rangeFromDate}
                        onChange={(e) =>
                          handleRangeFromDateChange(e.target.value)
                        }
                      />
                    </div>
                  </div>
                  <div className="fetch-date-range-row">
                    <span className="fetch-range-label">To</span>
                    <div className="fetch-range-days-group">
                      <input
                        type="number"
                        className="form-input fetch-range-days-input"
                        min={0}
                        value={rangeToDays}
                        onChange={(e) =>
                          handleRangeToDaysChange(e.target.value)
                        }
                      />
                      <span className="fetch-range-days-suffix">days ago</span>
                    </div>
                    <div className="fetch-range-date-wrap">
                      <input
                        type="date"
                        className="form-input fetch-range-date-input"
                        value={rangeToDate}
                        onChange={(e) =>
                          handleRangeToDateChange(e.target.value)
                        }
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Max paper age gate */}
            <div className="fetch-form-group">
              <label className="fetch-form-label">
                Max Paper Age
                <span className="fetch-form-label-hint">
                  Papers older than this many years are not added to the inbox
                  (0 = no limit). Papers already recommended or in the library
                  are always skipped regardless.
                </span>
              </label>
              <div className="fetch-last-custom-row">
                <input
                  type="number"
                  className="form-input fetch-last-custom-input"
                  min={0}
                  value={maxAgeYears}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    if (!isNaN(n) && n >= 0) setMaxAgeYears(n);
                    else if (e.target.value === "") setMaxAgeYears(0);
                  }}
                />
                <span className="fetch-last-custom-suffix">years</span>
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

            {/* Force re-scan */}
            <div
              className="fetch-form-group"
              style={{ marginBottom: "0.25rem" }}
            >
              <label
                className="fetch-rule-checkbox"
                style={{ fontWeight: "normal" }}
              >
                <input
                  type="checkbox"
                  checked={forceRescan}
                  onChange={(e) => setForceRescan(e.target.checked)}
                />
                <span>Force re-scan (ignore existing scan records)</span>
              </label>
            </div>
          </div>
        )}

        {status !== "idle" && (
          <div className="fetch-dialog-body">
            {/* Progress summary */}
            <div className="fetch-progress-summary">
              <div className="fetch-progress-status">
                {status === "running" && <span className="fetch-spinner" />}
                {status === "cancelling" && <span className="fetch-spinner" />}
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
                  {status === "cancelling" && "Cancelling..."}
                  {status === "done" && "Scan complete"}
                  {status === "error" && "Scan failed"}
                </span>
              </div>
              <div className="fetch-progress-stats">
                {totalArticles > 0 && (
                  <span>Articles scanned: {totalArticles}</span>
                )}
                {matched > 0 && <span>Matched: {matched}</span>}
                {skippedFiles > 0 && (
                  <span>Skipped (already scanned): {skippedFiles}</span>
                )}
                {skippedInLibrary > 0 && (
                  <span>Skipped (already in library): {skippedInLibrary}</span>
                )}
                {skippedExcluded > 0 && (
                  <span>Skipped (previously trashed): {skippedExcluded}</span>
                )}
                {skippedOld > 0 && (
                  <span>Skipped (older than max age): {skippedOld}</span>
                )}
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
          {(status === "running" || status === "cancelling") && (
            <button
              className="btn btn-danger"
              onClick={handleCancel}
              disabled={status === "cancelling"}
            >
              {status === "cancelling" ? "Cancelling..." : "Cancel Scan"}
            </button>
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
