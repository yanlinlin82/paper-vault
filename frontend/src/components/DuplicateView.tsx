import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchDuplicates } from "../api";
import type { DuplicateGroup } from "../types";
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

export default function DuplicateView({ onClose, onChanged }: Props) {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [confidence, setConfidence] = useState<"all" | "high" | "low">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    fetchDuplicates()
      .then((data) => setGroups(data.groups))
      .catch((err: unknown) => {
        console.error("DuplicateView: scan failed", err);
        setError(err instanceof Error ? err.message : "Duplicate scan failed");
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const filtered = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return groups.filter((group) => {
      if (confidence !== "all" && group.confidence !== confidence) return false;
      if (tokens.length === 0) return true;
      const text = groupSearchText(group);
      return tokens.every((token) => text.includes(token));
    });
  }, [groups, query, confidence]);

  const selected = groups.find((group) => group.id === selectedId) ?? null;

  return (
    <div className="dup-workspace">
      <header className="dup-header">
        <h2>Find Duplicates</h2>
        <span className="dup-count">
          {filtered.length} of {groups.length} group{groups.length === 1 ? "" : "s"}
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
        </div>
        <div className="dup-header-actions">
          <button className="btn btn-small" onClick={load}>
            Rescan
          </button>
          <button className="btn btn-small btn-cancel" onClick={onClose}>
            Close
          </button>
        </div>
      </header>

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
              <button
                key={group.id}
                type="button"
                className={`dup-group${selectedId === group.id ? " active" : ""}`}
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
                </div>
                <div className="dup-group-title">{groupTitle(group)}</div>
                <div className="dup-group-meta">
                  {group.members.map((member) => member.key).join(" · ")}
                </div>
                <div className="dup-group-meta">{reasonText(group)}</div>
                {group.warnings.length > 0 && (
                  <div className="dup-group-warn">{group.warnings.join(" ")}</div>
                )}
              </button>
            ))
          )}
        </aside>

        <section className="dup-detail">
          {selected ? (
            <DuplicateMergeEditor
              key={selected.id}
              keys={selected.members.map((member) => member.key)}
              warnings={selected.warnings}
              onChanged={onChanged}
              onDone={() => {
                setSelectedId(null);
                load();
              }}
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
