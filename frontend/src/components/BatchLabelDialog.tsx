import { useState, useEffect, useRef } from "react";
import {
  fetchLabels,
  addPaperLabel,
  removePaperLabel,
  createLabel,
} from "../api";
import { labelColorClass } from "../labelColors";
import type { LabelInfo } from "../types";

interface Props {
  paperKeys: string[];
  currentLabels: Map<string, string[]>; // paperKey -> labels
  onDone: () => void;
  onClose: () => void;
}

export default function BatchLabelDialog({
  paperKeys,
  currentLabels,
  onDone,
  onClose,
}: Props) {
  const [allLabels, setAllLabels] = useState<LabelInfo[]>([]);
  const [pendingAdd, setPendingAdd] = useState<Set<string>>(new Set());
  const [pendingRemove, setPendingRemove] = useState<Set<string>>(new Set());
  const [filterText, setFilterText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Close on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [onClose]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  // Load all labels and focus input
  useEffect(() => {
    fetchLabels()
      .then(setAllLabels)
      .catch(() => {});
    inputRef.current?.focus();
  }, []);

  // Determine label states
  const allPapersHave = (label: string) =>
    paperKeys.every((k) => (currentLabels.get(k) ?? []).includes(label));
  const anyPaperHas = (label: string) =>
    paperKeys.some((k) => (currentLabels.get(k) ?? []).includes(label));

  const isChecked = (label: string) => {
    if (pendingRemove.has(label)) return false;
    if (pendingAdd.has(label)) return true;
    return allPapersHave(label);
  };

  const isMixed = (label: string) => {
    if (pendingAdd.has(label) || pendingRemove.has(label)) return false;
    return anyPaperHas(label) && !allPapersHave(label);
  };

  const handleToggle = (label: string) => {
    if (pendingAdd.has(label)) {
      // Pending add → switch to remove
      pendingAdd.delete(label);
      setPendingAdd(new Set(pendingAdd));
      setPendingRemove((prev) => new Set(prev).add(label));
    } else if (pendingRemove.has(label)) {
      // Pending remove → restore original
      pendingRemove.delete(label);
      setPendingRemove(new Set(pendingRemove));
    } else if (allPapersHave(label)) {
      // All have it → schedule removal
      setPendingRemove((prev) => new Set(prev).add(label));
    } else {
      // None or some have it → schedule add
      setPendingAdd((prev) => new Set(prev).add(label));
    }
  };

  // Classify and sort labels using pending-aware state:
  // 1. checked (isChecked = true), alphabetically
  // 2. indeterminate/mixed (isMixed = true), alphabetically
  // 3. unchecked (all others), alphabetically
  const sortedLabels = [...allLabels].sort((a, b) => {
    const aChecked = isChecked(a.name);
    const bChecked = isChecked(b.name);

    // Group: 0 = checked, 1 = mixed, 2 = unchecked
    const groupA = aChecked ? 0 : isMixed(a.name) ? 1 : 2;
    const groupB = bChecked ? 0 : isMixed(b.name) ? 1 : 2;
    if (groupA !== groupB) return groupA - groupB;
    return a.name.localeCompare(b.name);
  });

  const handleCreateAndToggle = async () => {
    const name = filterText.trim();
    if (!name) return;

    // If a label with this name already exists, just toggle it
    const existing = allLabels.find((l) => l.name === name);
    if (existing) {
      handleToggle(name);
      setFilterText("");
      inputRef.current?.focus();
      return;
    }

    try {
      await createLabel(name);
      const updated = await fetchLabels();
      setAllLabels(updated);
      setPendingAdd((prev) => new Set(prev).add(name));
      setFilterText("");
      inputRef.current?.focus();
    } catch {
      // ignore
    }
  };

  const handleApply = async () => {
    setSaving(true);
    setError(null);
    try {
      console.log("[BatchLabel] Apply clicked");
      console.log("[BatchLabel] paperKeys:", paperKeys);
      console.log("[BatchLabel] pendingAdd:", [...pendingAdd]);
      console.log("[BatchLabel] pendingRemove:", [...pendingRemove]);
      console.log(
        "[BatchLabel] currentLabels:",
        Object.fromEntries(currentLabels),
      );

      const ops: Promise<void>[] = [];
      const opDesc: string[] = [];
      for (const key of paperKeys) {
        for (const label of pendingAdd) {
          if (!(currentLabels.get(key) ?? []).includes(label)) {
            ops.push(addPaperLabel(key, label).then(() => {}));
            opDesc.push(`ADD ${key} <- ${label}`);
          }
        }
        for (const label of pendingRemove) {
          if ((currentLabels.get(key) ?? []).includes(label)) {
            ops.push(removePaperLabel(key, label).then(() => {}));
            opDesc.push(`REM ${key} -> ${label}`);
          }
        }
      }
      console.log("[BatchLabel] operations:", opDesc);

      const results = await Promise.allSettled(ops);
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.status === "fulfilled") {
          console.log("[BatchLabel] OK:", opDesc[i]);
        } else {
          console.log("[BatchLabel] FAIL:", opDesc[i], r.reason);
        }
      }

      const rejected = results.filter(
        (r) => r.status === "rejected",
      ) as PromiseRejectedResult[];
      if (rejected.length > 0) {
        const msg = rejected[0].reason?.message || "Request failed";
        console.log("[BatchLabel] Some operations failed, keeping dialog open");
        setError(
          `${rejected.length} operation${rejected.length > 1 ? "s" : ""} failed. First error: ${msg}`,
        );
      }
      if (rejected.length < ops.length) {
        console.log("[BatchLabel] Calling onDone()");
        onDone();
      } else {
        console.log("[BatchLabel] All operations failed, NOT calling onDone()");
      }
    } finally {
      setSaving(false);
    }
  };

  // Auto-scroll the highlighted item into view
  useEffect(() => {
    const el = listRef.current?.children[highlightIdx] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightIdx]);

  // Filter labels by input text
  const filteredLabels = sortedLabels.filter(
    (l) =>
      !filterText || l.name.toLowerCase().includes(filterText.toLowerCase()),
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(i + 1, filteredLabels.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && filteredLabels[highlightIdx]) {
      // Enter on a highlighted item toggles it
      e.preventDefault();
      handleToggle(filteredLabels[highlightIdx].name);
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  const hasChanges = pendingAdd.size > 0 || pendingRemove.size > 0;

  return (
    <div className="label-popover" ref={popoverRef}>
      <div className="label-popover-header">
        <span className="label-popover-title">
          Labels ({paperKeys.length} papers)
        </span>
      </div>
      {error && (
        <div
          className="label-popover-error"
          style={{
            padding: "0.3rem 0.5rem",
            fontSize: "0.75rem",
            color: "var(--danger, #e53e3e)",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          {error}
        </div>
      )}
      <div className="label-popover-search">
        <input
          ref={inputRef}
          type="text"
          placeholder="Filter or create label..."
          value={filterText}
          onChange={(e) => {
            setFilterText(e.target.value);
            setHighlightIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && filteredLabels.length === 0) {
              // No matching labels — create a new one
              handleCreateAndToggle();
            } else if (e.key === "Enter") {
              // Matching labels exist — use arrow+Enter navigation
              handleKeyDown(e);
            } else {
              handleKeyDown(e);
            }
          }}
        />
        <button className="btn btn-small" onClick={handleCreateAndToggle}>
          Create
        </button>
      </div>
      <div className="label-popover-list" ref={listRef}>
        {filteredLabels.length === 0 ? (
          <div className="label-popover-empty">
            {filterText
              ? `No labels matching "${filterText}"`
              : "No labels yet"}
          </div>
        ) : (
          filteredLabels.map((li, i) => (
            <label
              key={li.name}
              className="label-popover-item"
              style={{
                background:
                  i === highlightIdx ? "var(--bg-selected)" : "transparent",
              }}
            >
              <input
                type="checkbox"
                checked={isChecked(li.name)}
                ref={(el) => {
                  if (el) el.indeterminate = isMixed(li.name);
                }}
                onChange={() => handleToggle(li.name)}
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
      <div className="label-popover-actions">
        <button className="btn btn-small btn-cancel" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn btn-small btn-primary"
          disabled={saving || !hasChanges}
          onClick={handleApply}
        >
          {saving ? "Applying..." : "Apply"}
        </button>
      </div>
    </div>
  );
}
