import { useCallback, useEffect, useMemo, useState } from "react";
import {
  dismissDuplicates,
  fetchDuplicates,
  mergeDuplicateBatch,
  undismissDuplicates,
} from "../api";
import type {
  DuplicateBatchGroupResult,
  DuplicateBatchResult,
  DuplicateGroup,
  DuplicateMergeResult,
} from "../types";
import DuplicateMergeEditor from "./DuplicateMergeEditor";
import "./DuplicateView.css";

interface Props {
  onClose: () => void;
  /** Called after a merge so the caller can reload the paper list. */
  onChanged: () => void;
}

/** Everything a keyword search should match, per group. */
function groupSearchText(group: DuplicateGroup): string {
  const parts: string[] = [group.id, group.confidence];
  for (const reason of group.reasons) {
    parts.push(reason.type, reason.value);
  }
  for (const member of group.members) {
    parts.push(
      member.key,
      member.title,
      member.author,
      member.year,
      member.journal,
      member.doi,
      member.pmid,
    );
  }
  return parts.join(" ").toLowerCase();
}

function groupTitle(group: DuplicateGroup): string {
  const first = group.members[0];
  return first ? first.title || first.key : group.id;
}

function reasonText(group: DuplicateGroup): string {
  return group.reasons
    .map((reason) =>
      reason.type === "title"
        ? `title ${reason.value.split("|")[1] || ""}`.trim()
        : `${reason.type} ${reason.value}`,
    )
    .join(" · ");
}

/** Groups without identifier warnings may be merged automatically. */
function isBatchEligible(group: DuplicateGroup): boolean {
  return group.warnings.length === 0 && !group.dismissed;
}

export default function DuplicateView({ onClose, onChanged }: Props) {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [confidence, setConfidence] = useState<"all" | "high" | "low">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedGroups, setCheckedGroups] = useState<Set<string>>(new Set());
  const [batchConfirm, setBatchConfirm] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchTotal, setBatchTotal] = useState(0);
  const [batchDone, setBatchDone] = useState(0);
  const [batchLabel, setBatchLabel] = useState("");
  const [batchStatus, setBatchStatus] = useState<
    Record<string, "pending" | "running" | "merged" | "failed">
  >({});
  const [batchResult, setBatchResult] = useState<DuplicateBatchResult | null>(null);
  const [batchError, setBatchError] = useState("");
  const [notice, setNotice] = useState("");
  const [mergedAny, setMergedAny] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const [dismissedCount, setDismissedCount] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    fetchDuplicates(showDismissed)
      .then((data) => {
        setGroups(data.groups);
        setDismissedCount(data.dismissed_count);
        setCheckedGroups(new Set());
        setBatchStatus({});
        setNotice("");
        setBatchResult(null);
      })
      .catch((err: unknown) => {
        console.error("DuplicateView: scan failed", err);
        setError(err instanceof Error ? err.message : "Duplicate scan failed");
      })
      .finally(() => setLoading(false));
  }, [showDismissed]);

  useEffect(() => {
    load();
  }, [load]);

  const handleClose = useCallback(() => {
    if (batchRunning) return;
    // The library behind the workspace only needs refreshing once, on exit,
    // instead of after every merge.
    if (mergedAny) onChanged();
    onClose();
  }, [batchRunning, mergedAny, onChanged, onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose]);

  const filtered = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return groups.filter((group) => {
      if (confidence !== "all" && group.confidence !== confidence) return false;
      if (tokens.length === 0) return true;
      const text = groupSearchText(group);
      return tokens.every((token) => text.includes(token));
    });
  }, [groups, query, confidence]);

  const eligibleGroups = groups.filter(isBatchEligible);
  const selectedGroups = eligibleGroups.filter((group) => checkedGroups.has(group.id));
  const allSelected =
    eligibleGroups.length > 0 &&
    eligibleGroups.every((group) => checkedGroups.has(group.id));

  const selected = groups.find((group) => group.id === selectedId) ?? null;

  const toggleGroup = (id: string) => {
    setCheckedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllEligible = () => {
    setCheckedGroups(
      allSelected ? new Set() : new Set(eligibleGroups.map((group) => group.id)),
    );
  };

  const handleMerged = (groupId: string, result: DuplicateMergeResult) => {
    // Advance to the next group in the current filtered order without
    // re-scanning: the other groups do not overlap the merged one.
    const index = filtered.findIndex((group) => group.id === groupId);
    const remaining = filtered.filter((group) => group.id !== groupId);
    const next =
      remaining.length === 0
        ? null
        : remaining[Math.min(Math.max(index, 0), remaining.length - 1)];

    setGroups((prev) => prev.filter((group) => group.id !== groupId));
    setSelectedId(next ? next.id : null);
    setBatchResult(null);
    setNotice(
      `Merged ${result.key}: ${result.files.copied} file(s) copied, ` +
        `${result.files.skipped} duplicate(s) skipped.`,
    );
    setMergedAny(true);
  };

  /** Remove a group locally and select the next one in the current order. */
  const advanceAfterRemoval = (groupId: string) => {
    const index = filtered.findIndex((group) => group.id === groupId);
    const remaining = filtered.filter((group) => group.id !== groupId);
    const next =
      remaining.length === 0
        ? null
        : remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
    setGroups((prev) => prev.filter((group) => group.id !== groupId));
    setSelectedId(next ? next.id : null);
  };

  const dismissSelected = async (group: DuplicateGroup) => {
    try {
      await dismissDuplicates(group.members.map((member) => member.key));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not dismiss group");
      return;
    }
    if (showDismissed) {
      setGroups((prev) =>
        prev.map((item) =>
          item.id === group.id ? { ...item, dismissed: true } : item,
        ),
      );
    } else {
      advanceAfterRemoval(group.id);
      setDismissedCount((count) => count + 1);
    }
    setNotice(`Marked “${groupTitle(group)}” as not a duplicate.`);
  };

  const restoreSelected = async (group: DuplicateGroup) => {
    try {
      await undismissDuplicates(group.members.map((member) => member.key));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not restore group");
      return;
    }
    if (showDismissed) {
      setGroups((prev) =>
        prev.map((item) =>
          item.id === group.id ? { ...item, dismissed: false } : item,
        ),
      );
      setNotice(`Restored “${groupTitle(group)}” to pending.`);
    } else {
      load();
    }
  };

  const runBatch = async () => {
    if (batchRunning) return;
    const groupsToMerge = selectedGroups.map((group) => ({
      id: group.id,
      title: groupTitle(group),
      keys: group.members.map((member) => member.key),
    }));
    if (groupsToMerge.length === 0) return;

    setBatchConfirm(false);
    setBatchRunning(true);
    setBatchTotal(groupsToMerge.length);
    setBatchDone(0);
    setBatchError("");
    setBatchResult(null);
    setNotice("");
    setBatchStatus(
      Object.fromEntries(
        groupsToMerge.map((group) => [group.id, "pending" as const]),
      ),
    );

    const results: DuplicateBatchGroupResult[] = [];
    let merged = 0;
    let failed = 0;

    try {
      // One request per group keeps the progress real and isolates failures.
      for (const [index, group] of groupsToMerge.entries()) {
        setBatchLabel(group.title);
        setBatchStatus((prev) => ({ ...prev, [group.id]: "running" }));
        let ok = false;
        try {
          const result = await mergeDuplicateBatch([group.keys]);
          results.push(...result.results);
          merged += result.merged;
          failed += result.failed;
          ok = result.failed === 0 && result.merged > 0;
        } catch (err: unknown) {
          failed += 1;
          results.push({
            keys: group.keys,
            error: err instanceof Error ? err.message : "Batch merge failed",
          });
        }
        setBatchStatus((prev) => ({
          ...prev,
          [group.id]: ok ? "merged" : "failed",
        }));
        setBatchDone(index + 1);
      }

      // Keep the failed groups for review and drop the rest locally instead of
      // re-scanning the whole library.
      const failedSignatures = new Set(
        results
          .filter((result) => result.error)
          .map((result) => result.keys.join("\u0000")),
      );
      const removedIds = new Set(
        groupsToMerge
          .filter((group) => !failedSignatures.has(group.keys.join("\u0000")))
          .map((group) => group.id),
      );
      setGroups((prev) => prev.filter((group) => !removedIds.has(group.id)));
      if (selectedId && removedIds.has(selectedId)) {
        const remaining = filtered.filter((group) => !removedIds.has(group.id));
        setSelectedId(remaining.length > 0 ? remaining[0].id : null);
      }

      setBatchResult({ results, merged, failed });
      setCheckedGroups(new Set());
      setBatchStatus((prev) => {
        const next: Record<
          string,
          "pending" | "running" | "merged" | "failed"
        > = {};
        for (const group of groupsToMerge) {
          if (failedSignatures.has(group.keys.join("\u0000"))) {
            next[group.id] = "failed";
          }
        }
        return next;
      });
      if (merged > 0) setMergedAny(true);
    } catch (err: unknown) {
      setBatchError(err instanceof Error ? err.message : "Batch merge failed");
    } finally {
      setBatchRunning(false);
      setBatchLabel("");
    }
  };

  return (
    <div className="dup-workspace">
      <header className="dup-header">
        <h2>Find Duplicates</h2>
        <span className="dup-count">
          {filtered.length} of {groups.length} group{groups.length === 1 ? "" : "s"}
          {!showDismissed && dismissedCount > 0
            ? ` · ${dismissedCount} dismissed`
            : ""}
        </span>
        <input
          className="dup-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search title, author, year, journal, DOI, PMID, key…"
          aria-label="Search duplicates"
        />
        <div className="dup-filters">
          {(["all", "high", "low"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={`dup-filter-btn${confidence === value ? " active" : ""}`}
              onClick={() => setConfidence(value)}
            >
              {value === "all" ? "All" : value === "high" ? "High" : "Possible"}
            </button>
          ))}
          <button
            type="button"
            className={`dup-filter-btn${showDismissed ? " active" : ""}`}
            onClick={() => setShowDismissed((value) => !value)}
            disabled={batchRunning}
          >
            {showDismissed
              ? "Hide dismissed"
              : `Show dismissed${dismissedCount > 0 ? ` (${dismissedCount})` : ""}`}
          </button>
        </div>
        <div className="dup-header-actions">
          <button className="btn btn-small" onClick={load} disabled={batchRunning}>
            Rescan
          </button>
          <button
            className="btn btn-small btn-cancel"
            onClick={handleClose}
            disabled={batchRunning}
          >
            Close
          </button>
        </div>
      </header>

      <div className="dup-batch-bar">
        <button
          className="btn btn-small"
          disabled={eligibleGroups.length === 0 || batchRunning}
          onClick={selectAllEligible}
        >
          {allSelected
            ? "Clear selection"
            : `Select all eligible (${eligibleGroups.length})`}
        </button>
        <button
          className="btn btn-small"
          disabled={selectedGroups.length === 0 || batchRunning}
          onClick={() => setBatchConfirm(true)}
        >
          Merge selected ({selectedGroups.length})
        </button>
        <span className="dup-batch-note">
          Groups without identifier warnings; every file and AI category is
          copied, then the sources move to Trash.
        </span>
        {batchConfirm && (
          <span className="dup-batch-confirm">
            <button className="btn btn-small" disabled={batchRunning} onClick={runBatch}>
              Confirm merge
            </button>
            <button
              className="btn btn-small btn-cancel"
              disabled={batchRunning}
              onClick={() => setBatchConfirm(false)}
            >
              Cancel
            </button>
          </span>
        )}
        {notice && (
          <span className="dup-batch-status">
            {notice}
            <button className="btn btn-small btn-cancel" onClick={() => setNotice("")}>
              Dismiss
            </button>
          </span>
        )}
        {batchRunning && (
          <span className="dup-batch-status" role="status">
            Merging {batchDone}/{batchTotal}
            {batchTotal > 0
              ? ` (${Math.round((batchDone / batchTotal) * 100)}%)`
              : ""}
            {batchLabel ? ` · ${batchLabel}` : ""}…
          </span>
        )}
        {batchRunning && batchTotal > 0 && (
          <span
            className="dup-batch-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={batchTotal}
            aria-valuenow={batchDone}
          >
            <span style={{ width: `${(batchDone / batchTotal) * 100}%` }} />
          </span>
        )}
        {batchError && <span className="dialog-error">{batchError}</span>}
        {batchResult && (
          <>
            <span className="dup-batch-status">
              Merged {batchResult.merged} group(s); {batchResult.failed} failed.
            </span>
            {batchResult.failed > 0 && (
              <span className="dialog-error">
                {batchResult.results
                  .filter((result) => result.error)
                  .map((result) => result.error)
                  .join("; ")}
              </span>
            )}
            <button
              className="btn btn-small btn-cancel"
              onClick={() => setBatchResult(null)}
            >
              Dismiss
            </button>
          </>
        )}
      </div>

      <div className="dup-body">
        <aside className="dup-groups">
          {loading ? (
            <div className="dup-groups-status">Scanning library...</div>
          ) : error ? (
            <div className="dup-groups-status">
              <div className="dialog-error">{error}</div>
              <button className="btn btn-small" onClick={load}>
                Retry
              </button>
            </div>
          ) : groups.length === 0 ? (
            <div className="dup-groups-status">No duplicates found.</div>
          ) : filtered.length === 0 ? (
            <div className="dup-groups-status">No groups match your filter.</div>
          ) : (
            filtered.map((group) => (
              <div
                key={group.id}
                className={`dup-group${selectedId === group.id ? " active" : ""}`}
              >
                {isBatchEligible(group) && (
                  <input
                    type="checkbox"
                    className="dup-group-check"
                    aria-label={`Select ${groupTitle(group)} for batch merge`}
                    checked={checkedGroups.has(group.id)}
                    disabled={batchRunning}
                    onChange={() => toggleGroup(group.id)}
                  />
                )}
                <button
                  type="button"
                  className="dup-group-main"
                  onClick={() => setSelectedId(group.id)}
                >
                  <div className="dup-group-head">
                    <span className={`dup-badge ${group.confidence}`}>
                      {group.confidence === "high" ? "High" : "Possible"}
                    </span>
                    <span>{group.members.length} papers</span>
                    {group.warnings.length > 0 && (
                      <span className="dup-warn-tag">verify</span>
                    )}
                    {group.dismissed && (
                      <span className="dup-dismissed-tag">dismissed</span>
                    )}
                  </div>
                  <div className="dup-group-title">{groupTitle(group)}</div>
                  <div className="dup-group-meta">
                    {group.members.map((member) => member.key).join(" · ")}
                  </div>
                  <div className="dup-group-meta">{reasonText(group)}</div>
                  {group.warnings.length > 0 && (
                    <div className="dup-group-warn">{group.warnings.join(" ")}</div>
                  )}
                  {batchStatus[group.id] && (
                    <div
                      className={`dup-group-batch dup-group-batch--${batchStatus[group.id]}`}
                    >
                      {batchStatus[group.id] === "pending" && "Queued"}
                      {batchStatus[group.id] === "running" && "Merging…"}
                      {batchStatus[group.id] === "merged" && "Merged"}
                      {batchStatus[group.id] === "failed" && "Failed"}
                    </div>
                  )}
                </button>
              </div>
            ))
          )}
        </aside>

        <section className="dup-detail">
          {batchRunning ? (
            <div className="dup-empty">
              Merging {batchDone}/{batchTotal}
              {batchLabel ? ` · ${batchLabel}` : ""}…
            </div>
          ) : selected ? (
            <DuplicateMergeEditor
              key={selected.id}
              keys={selected.members.map((member) => member.key)}
              warnings={selected.warnings}
              dismissed={selected.dismissed}
              onMerged={(result) => handleMerged(selected.id, result)}
              onDismiss={() => dismissSelected(selected)}
              onRestore={() => restoreSelected(selected)}
              onReload={load}
              onEdited={() => setMergedAny(true)}
            />
          ) : (
            <div className="dup-empty">
              Select a group on the left to compare its papers side by side.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
