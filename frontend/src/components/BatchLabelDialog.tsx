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
  const [newLabelName, setNewLabelName] = useState("");
  const [saving, setSaving] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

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

  // Load all labels
  useEffect(() => {
    fetchLabels()
      .then(setAllLabels)
      .catch(() => {});
  }, []);

  // Determine label states
  const allPapersHave = (label: string) =>
    paperKeys.every((k) => (currentLabels.get(k) ?? []).includes(label));
  const anyPaperHas = (label: string) =>
    paperKeys.some((k) => (currentLabels.get(k) ?? []).includes(label));

  // Classify and sort labels:
  // 1. labels all papers have (checked), alphabetically
  // 2. labels some papers have (indeterminate), alphabetically
  // 3. labels no papers have (unchecked), alphabetically
  const sortedLabels = [...allLabels].sort((a, b) => {
    const aAll = allPapersHave(a.name);
    const bAll = allPapersHave(b.name);
    const aSome = anyPaperHas(a.name);
    const bSome = anyPaperHas(b.name);

    // Compute group: 0 = all have, 1 = some have, 2 = none have
    const groupA = aAll ? 0 : aSome ? 1 : 2;
    const groupB = bAll ? 0 : bSome ? 1 : 2;
    if (groupA !== groupB) return groupA - groupB;
    return a.name.localeCompare(b.name);
  });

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

  const isChecked = (label: string) => {
    if (pendingRemove.has(label)) return false;
    if (pendingAdd.has(label)) return true;
    return allPapersHave(label);
  };

  const isMixed = (label: string) => {
    if (pendingAdd.has(label) || pendingRemove.has(label)) return false;
    return anyPaperHas(label) && !allPapersHave(label);
  };

  const handleCreateAndToggle = async () => {
    const name = newLabelName.trim();
    if (!name) return;
    try {
      await createLabel(name);
      const updated = await fetchLabels();
      setAllLabels(updated);
      setPendingAdd((prev) => new Set(prev).add(name));
      setNewLabelName("");
    } catch {
      // ignore
    }
  };

  const handleApply = async () => {
    setSaving(true);
    try {
      const ops: Promise<void>[] = [];
      for (const key of paperKeys) {
        for (const label of pendingAdd) {
          if (!(currentLabels.get(key) ?? []).includes(label)) {
            ops.push(addPaperLabel(key, label).then(() => {}));
          }
        }
        for (const label of pendingRemove) {
          if ((currentLabels.get(key) ?? []).includes(label)) {
            ops.push(removePaperLabel(key, label).then(() => {}));
          }
        }
      }
      await Promise.allSettled(ops);
      onDone();
    } finally {
      setSaving(false);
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
      <div className="label-popover-body">
        <div className="label-popover-section">
          {sortedLabels.length === 0 ? (
            <div className="label-popover-empty">No labels yet</div>
          ) : (
            sortedLabels.map((li) => (
              <label key={li.name} className="label-popover-item">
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
        <div className="label-popover-section">
          <div className="label-popover-section-title">New label</div>
          <div className="label-popover-create">
            <input
              type="text"
              placeholder="Label name"
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateAndToggle();
              }}
            />
            <button className="btn btn-small" onClick={handleCreateAndToggle}>
              Create
            </button>
          </div>
        </div>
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
