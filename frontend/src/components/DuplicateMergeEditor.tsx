import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyIdentifierCorrection,
  fetchDuplicatePlan,
  lookupPaper,
  mergeDuplicates,
  verifyDuplicates,
} from "../api";
import type {
  DuplicateAiOptions,
  DuplicateAiSummary,
  DuplicateMergePlan,
  DuplicateMergeResult,
  DuplicateSource,
  DuplicateVerifyResult,
  Paper,
} from "../types";

interface Props {
  keys: string[];
  /** Suspicious identifiers reported by the scan; require explicit confirmation. */
  warnings?: string[];
  /** The group is currently marked "not a duplicate". */
  dismissed?: boolean;
  /** Called with the merged result; the parent advances to the next group. */
  onMerged: (result: DuplicateMergeResult) => void;
  /** Mark this group as not a duplicate and hide it from the pending list. */
  onDismiss?: () => void;
  /** Restore a dismissed group to the pending list. */
  onRestore?: () => void;
  /** Re-scan the library after a correction changes the grouping. */
  onReload?: () => void;
  /** Notify the parent that a paper was edited (so the library reloads on exit). */
  onEdited?: () => void;
}


/** Display order for fields; unknown fields follow alphabetically. */
const FIELD_ORDER = [
  "title",
  "author",
  "year",
  "date",
  "journal",
  "booktitle",
  "volume",
  "number",
  "pages",
  "publisher",
  "doi",
  "pmid",
  "pmcid",
  "eprint",
  "archiveprefix",
  "abstract",
  "keywords",
  "url",
  "school",
  "institution",
  "note",
];

const LONG_FIELDS = new Set(["abstract", "note", "keywords"]);

const LOOKUP_ID = "__lookup__";
const SUGGESTED_ID = "__suggested__";

/** Paper fields are top-level strings; these keys are metadata, not fields. */
const NON_FIELD_KEYS = new Set([
  "key",
  "entry_type",
  "raw_bib",
  "files",
  "labels",
  "star",
  "has_notes",
  "translated_title",
  "translated_abstract",
  "added_at",
  "last_read_at",
  "authors",
  "requires_browser",
  "browser_url",
  "browser_message",
  "url_fallback",
  "url_suggestion",
  "candidates",
  "import_source",
  "import_title_matched",
  "import_file_error",
  "previous_key",
]);

interface LookupCandidate {
  source: string;
  label: string;
  paper: Paper;
}

interface LookupResponse {
  candidates?: LookupCandidate[];
  requires_browser?: boolean;
  browser_message?: string;
  url_fallback?: boolean;
  url_suggestion?: string;
}

function fileId(key: string, name: string): string {
  return `${key}\u0000${name}`;
}

function splitFileId(id: string): { key: string; name: string } {
  const [key, name] = id.split("\u0000");
  return { key, name };
}

function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function aiTotals(sources: DuplicateSource[]): DuplicateAiSummary {
  const totals: DuplicateAiSummary = {
    translate: false,
    summary: false,
    chat: 0,
    interpret: false,
    annotations: 0,
    pdf_notes: 0,
  };
  for (const source of sources) {
    if (source.ai.translate) totals.translate = true;
    if (source.ai.summary) totals.summary = true;
    if (source.ai.interpret) totals.interpret = true;
    totals.chat += source.ai.chat;
    totals.annotations += source.ai.annotations;
    totals.pdf_notes += source.ai.pdf_notes;
  }
  return totals;
}

function paperFields(paper: Paper): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(paper)) {
    if (NON_FIELD_KEYS.has(name)) continue;
    if (typeof value === "string" && value.trim()) fields[name] = value;
  }
  return fields;
}

function orderedFieldNames(
  plan: DuplicateMergePlan,
  lookup: Record<string, string> | null,
): string[] {
  const names = new Set<string>();
  for (const source of plan.sources) {
    for (const name of Object.keys(source.fields)) names.add(name);
  }
  for (const name of Object.keys(plan.suggested.fields)) names.add(name);
  if (lookup) {
    for (const name of Object.keys(lookup)) names.add(name);
  }
  const preferred = FIELD_ORDER.filter((name) => names.has(name));
  const rest = [...names]
    .filter((name) => !FIELD_ORDER.includes(name))
    .sort((a, b) => a.localeCompare(b));
  return [...preferred, ...rest];
}

export default function DuplicateMergeEditor({
  keys,
  warnings,
  dismissed = false,
  onMerged,
  onDismiss,
  onRestore,
  onReload,
  onEdited,
}: Props) {
  const [plan, setPlan] = useState<DuplicateMergePlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [entryType, setEntryType] = useState("article");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [fieldSource, setFieldSource] = useState<Record<string, string>>({});
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [aiOptions, setAiOptions] = useState<DuplicateAiOptions>({
    translate: false,
    summary: false,
    chat: false,
    interpret: false,
    annotations: false,
    pdf_notes: false,
  });
  const [lookupId, setLookupId] = useState("");
  const [lookup, setLookup] = useState<{
    label: string;
    fields: Record<string, string>;
  } | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [verify, setVerify] = useState<DuplicateVerifyResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const [correctionNote, setCorrectionNote] = useState("");
  const [applying, setApplying] = useState("");
  const [applyingAll, setApplyingAll] = useState(false);
  /** Suggestions already applied, keyed by member key + field. */
  const [applied, setApplied] = useState<Set<string>>(new Set());

  // The parent re-renders while the user types in the search box; keying the
  // loader on the joined keys keeps the plan from being re-fetched on every
  // keystroke.
  const keysKey = keys.join("\u0000");

  const groupWarnings = warnings ?? [];
  const needsConfirmation = groupWarnings.length > 0;

  /** Fill every editor field from a freshly loaded plan. */
  const applyPlan = useCallback((data: DuplicateMergePlan) => {
    setPlan(data);
    setEntryType(data.suggested.entry_type || "article");
    setFieldValues({ ...data.suggested.fields });
    const sourceMap: Record<string, string> = {};
    for (const name of Object.keys(data.suggested.fields)) {
      sourceMap[name] = SUGGESTED_ID;
    }
    setFieldSource(sourceMap);

    const selected = new Set<string>();
    for (const source of data.sources) {
      for (const file of source.files) selected.add(fileId(source.key, file.name));
    }
    setSelectedFiles(selected);

    const nextTotals = aiTotals(data.sources);
    setAiOptions({
      translate: nextTotals.translate,
      summary: nextTotals.summary,
      chat: nextTotals.chat > 0,
      interpret: nextTotals.interpret,
      annotations: nextTotals.annotations > 0,
      pdf_notes: nextTotals.pdf_notes > 0,
    });
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    fetchDuplicatePlan(keys)
      .then(applyPlan)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load merge sources");
      })
      .finally(() => setLoading(false));
  }, [keysKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Re-read the plan in place (after a correction) without a loading flash. */
  const refreshPlan = useCallback(async () => {
    try {
      applyPlan(await fetchDuplicatePlan(keys));
    } catch (err: unknown) {
      setVerifyError(
        err instanceof Error ? err.message : "Could not reload merge sources",
      );
    }
  }, [keysKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);

  const totals = useMemo(() => (plan ? aiTotals(plan.sources) : null), [plan]);
  const fieldNames = useMemo(
    () => (plan ? orderedFieldNames(plan, lookup?.fields ?? null) : []),
    [plan, lookup],
  );
  const allFileIds = useMemo(() => {
    if (!plan) return [] as string[];
    const ids: string[] = [];
    for (const source of plan.sources) {
      for (const file of source.files) ids.push(fileId(source.key, file.name));
    }
    return ids;
  }, [plan]);

  const setField = (name: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [name]: value }));
    setFieldSource((prev) => ({ ...prev, [name]: "manual" }));
  };

  const pickField = (name: string, value: string, sourceId: string) => {
    setFieldValues((prev) => ({ ...prev, [name]: value }));
    setFieldSource((prev) => ({ ...prev, [name]: sourceId }));
  };

  const applySource = (source: DuplicateSource) => {
    const values: Record<string, string> = {};
    const sourceMap: Record<string, string> = {};
    for (const [name, value] of Object.entries(source.fields)) {
      if (!value.trim()) continue;
      values[name] = value;
      sourceMap[name] = source.key;
    }
    setFieldValues(values);
    setFieldSource(sourceMap);
    if (source.entry_type) setEntryType(source.entry_type);
  };

  const applyLookupAll = () => {
    if (!lookup) return;
    setFieldValues((prev) => ({ ...prev, ...lookup.fields }));
    setFieldSource((prev) => {
      const next = { ...prev };
      for (const name of Object.keys(lookup.fields)) next[name] = LOOKUP_ID;
      return next;
    });
  };

  const toggleFile = (id: string) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runLookup = async () => {
    const id = lookupId.trim();
    if (!id) return;
    setLookupLoading(true);
    setLookupError("");
    try {
      const raw = (await lookupPaper(id)) as unknown as Paper & LookupResponse;
      if (raw.requires_browser) {
        setLookupError(raw.browser_message || "This site cannot be fetched here.");
        return;
      }
      if (raw.url_fallback) {
        setLookupError(raw.url_suggestion || "Could not resolve this identifier.");
        return;
      }
      const candidate =
        raw.candidates?.find((item) => item.source === "paper")?.paper ??
        raw.candidates?.[0]?.paper ??
        raw;
      setLookup({ label: id, fields: paperFields(candidate) });
    } catch (err: unknown) {
      setLookupError(err instanceof Error ? err.message : "Lookup failed");
    } finally {
      setLookupLoading(false);
    }
  };

  const runVerify = async () => {
    setVerifying(true);
    setVerifyError("");
    setCorrectionNote("");
    setApplied(new Set());
    try {
      setVerify(await verifyDuplicates(keys));
    } catch (err: unknown) {
      setVerifyError(
        err instanceof Error
          ? err.message
          : "Could not verify identifiers (network access may be unavailable).",
      );
    } finally {
      setVerifying(false);
    }
  };

  const suggestionId = (memberKey: string, field: string) =>
    `${memberKey}\u0000${field}`;

  /** Apply one correction, keeping the verification panel usable for the rest. */
  const applyCorrection = async (
    memberKey: string,
    field: string,
    value: string,
  ) => {
    const id = suggestionId(memberKey, field);
    setApplying(id);
    setVerifyError("");
    try {
      await applyIdentifierCorrection({ key: memberKey, field, value });
      setApplied((prev) => new Set(prev).add(id));
      setCorrectionNote(
        value
          ? `Set ${field.toUpperCase()} on ${memberKey} to ${value}.`
          : `Cleared ${field.toUpperCase()} on ${memberKey}.`,
      );
      if (onEdited) onEdited();
      // Refresh the comparison table in place; the verification panel stays so
      // the other suggestions can still be applied one by one.
      await refreshPlan();
    } catch (err: unknown) {
      setVerifyError(err instanceof Error ? err.message : "Could not apply correction");
    } finally {
      setApplying("");
    }
  };

  /** Apply every pending correction, then re-check and re-scan once. */
  const applyAllCorrections = async () => {
    if (!verify || applyingAll) return;
    setApplyingAll(true);
    setVerifyError("");
    setCorrectionNote("");
    const done = new Set(applied);
    const failedFields: string[] = [];

    for (const member of verify.members) {
      for (const suggestion of member.suggestions) {
        const id = suggestionId(member.key, suggestion.field);
        if (done.has(id)) continue;
        try {
          await applyIdentifierCorrection({
            key: member.key,
            field: suggestion.field,
            value: suggestion.value,
          });
          done.add(id);
          setApplied(new Set(done));
        } catch (err: unknown) {
          failedFields.push(
            `${member.key} ${suggestion.field} (${
              err instanceof Error ? err.message : "failed"
            })`,
          );
        }
      }
    }

    if (failedFields.length) {
      setVerifyError("Could not apply: " + failedFields.join("; "));
    }
    if (onEdited) onEdited();
    await refreshPlan();
    await runVerify();
    setCorrectionNote(`Applied ${done.size - applied.size} correction(s).`);
    if (onReload) onReload();
    setApplyingAll(false);
  };

  const createMerged = async () => {
    if (!plan || busy) return;
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(fieldValues)) {
      if (value.trim()) fields[name] = value.trim();
    }
    const files = [...selectedFiles].map(splitFileId);

    setBusy(true);
    setMessage("");
    try {
      const merged = await mergeDuplicates({
        keys: plan.sources.map((source) => source.key),
        entry_type: entryType.trim() || "article",
        fields,
        files,
        ai: aiOptions,
      });
      onMerged(merged);
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : "Merge failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className="dup-empty">Loading sources...</div>;
  }

  if (error || !plan) {
    return (
      <div className="dup-empty">
        <div className="dialog-error">{error || "No sources"}</div>
        <button className="btn btn-small" onClick={load}>
          Retry
        </button>
      </div>
    );
  }

  const latestFields = lookup ? lookup.fields : null;

  // A row "differs" when the sources disagree: two or more distinct non-empty
  // values, or a value present in one source but missing from another.
  const rowDiffers = (name: string): boolean => {
    const values = plan.sources.map((source) =>
      (source.fields[name] || "").trim(),
    );
    const nonEmpty = new Set(values.filter(Boolean));
    if (nonEmpty.size > 1) return true;
    return nonEmpty.size === 1 && values.some((value) => !value);
  };

  const differingCount = fieldNames.filter(rowDiffers).length;
  const visibleFieldNames = onlyDiff
    ? fieldNames.filter(rowDiffers)
    : fieldNames;
  const columnCount = 1 + plan.sources.length + (latestFields ? 1 : 0) + 1;
  const pendingCorrections = verify
    ? verify.members.reduce(
        (total, member) =>
          total +
          member.suggestions.filter(
            (suggestion) =>
              !applied.has(suggestionId(member.key, suggestion.field)),
          ).length,
        0,
      )
    : 0;

  return (
    <div>
      <div className="dup-toolbar">
        <span className="dup-toolbar-label">Entry type</span>
        <input
          value={entryType}
          onChange={(event) => setEntryType(event.target.value)}
          placeholder="article"
          aria-label="Entry type"
          style={{ width: "8rem" }}
        />
        <span className="dup-toolbar-label">Fill all from</span>
        {plan.sources.map((source) => (
          <button
            key={source.key}
            className="btn btn-small"
            onClick={() => applySource(source)}
          >
            {source.key}
          </button>
        ))}
        {lookup && (
          <button className="btn btn-small" onClick={applyLookupAll}>
            Use lookup for all
          </button>
        )}
        <label className="dup-diff-toggle">
          <input
            type="checkbox"
            checked={onlyDiff}
            onChange={(event) => setOnlyDiff(event.target.checked)}
          />
          Only differences ({differingCount})
        </label>
        <button
          className="btn btn-small"
          disabled={verifying}
          onClick={runVerify}
          title="Resolve each PMID/DOI/PMCID against its external record"
        >
          {verifying ? "Checking identifiers…" : "Check identifiers"}
        </button>
        <span className="dup-lookup">
          <input
            value={lookupId}
            onChange={(event) => setLookupId(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") runLookup();
            }}
            placeholder="DOI / PMID / PMCID / arXiv"
            aria-label="Lookup identifier"
          />
          <button className="btn btn-small" disabled={lookupLoading} onClick={runLookup}>
            {lookupLoading ? "Looking up..." : "Look up"}
          </button>
          {lookup && (
            <button
              className="btn btn-small btn-cancel"
              onClick={() => {
                setLookup(null);
                setLookupError("");
              }}
            >
              Clear
            </button>
          )}
        </span>
      </div>
      {lookup && (
        <div className="dup-count" style={{ marginBottom: "0.35rem" }}>
          Latest data for {lookup.label} is offered as the "Latest" column.
        </div>
      )}
      {lookupError && <div className="dialog-error">{lookupError}</div>}

      {dismissed && (
        <div className="dup-dismissed-banner">
          <span>
            This group is marked as not a duplicate and is hidden from the
            pending list.
          </span>
          {onRestore && (
            <button className="btn btn-small" onClick={onRestore}>
              Restore to pending
            </button>
          )}
        </div>
      )}

      {verifyError && <div className="dialog-error">{verifyError}</div>}
      {correctionNote && <div className="dup-count">{correctionNote}</div>}
      {verify && (
        <div
          className={`dup-verify${verify.likely_not_duplicates ? " suspect" : ""}`}
        >
          <div className="dup-verify-summary">{verify.summary}</div>
          {verify.members.map((member) => (
            <div key={member.key} className="dup-verify-member">
              <div className="dup-verify-head">
                <span
                  className={`dup-badge ${member.verdict === "ok" ? "high" : "low"}`}
                >
                  {member.verdict}
                </span>
                <span className="dup-verify-key">{member.key}</span>
              </div>
              {member.checks.map((check) => (
                <div
                  key={`${member.key}:${check.field}`}
                  className={`dup-verify-check dup-verify-${check.status}`}
                  title={check.message}
                >
                  <span className="dup-verify-field">
                    {check.field.toUpperCase()}
                  </span>
                  <span className="dup-verify-value">{check.value}</span>
                  <span className="dup-verify-status">
                    {check.status === "mismatch"
                      ? "wrong"
                      : check.status.replace("_", " ")}
                  </span>
                  {check.resolved_title && (
                    <span className="dup-verify-resolved">
                      resolves to: {check.resolved_title}
                    </span>
                  )}
                </div>
              ))}
              {member.suggestions.map((suggestion) => {
                const id = suggestionId(member.key, suggestion.field);
                const isApplied = applied.has(id);
                return (
                  <div
                    key={`${member.key}:${suggestion.field}`}
                    className="dup-verify-suggestion"
                  >
                    <span>
                      {suggestion.action === "set"
                        ? `Set ${suggestion.field.toUpperCase()} to ${suggestion.value}`
                        : `Clear ${suggestion.field.toUpperCase()}`}
                      {" — "}
                      {suggestion.reason}
                    </span>
                    {isApplied ? (
                      <span className="dup-verify-applied">Applied</span>
                    ) : (
                      <button
                        className="btn btn-small"
                        disabled={applying === id || applyingAll}
                        onClick={() =>
                          applyCorrection(
                            member.key,
                            suggestion.field,
                            suggestion.value,
                          )
                        }
                      >
                        {applying === id ? "Applying…" : "Apply"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <div className="dup-verify-actions">
            {pendingCorrections > 0 && (
              <button
                className="btn btn-small"
                disabled={applyingAll || verifying}
                onClick={applyAllCorrections}
              >
                {applyingAll
                  ? "Applying all…"
                  : `Apply all corrections (${pendingCorrections})`}
              </button>
            )}
            {verify.likely_not_duplicates && onDismiss && !dismissed && (
              <button className="btn btn-small" onClick={onDismiss}>
                Mark as not a duplicate
              </button>
            )}
          </div>
        </div>
      )}

      {needsConfirmation && (
        <div>
          <div className="dup-warning">{groupWarnings.join(" ")}</div>
          <label className="dup-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            I have verified these records describe the same paper.
          </label>
        </div>
      )}

      <div className="dup-compare-wrap">
        <table className="dup-compare">
          <thead>
            <tr>
              <th className="dup-field">Field</th>
              {plan.sources.map((source) => (
                <th key={source.key}>
                  {source.key}
                  <div className="dup-th-sub">
                    {source.entry_type} · {source.fields.year || "?"}
                  </div>
                </th>
              ))}
              {latestFields && <th>Latest</th>}
              <th className="dup-merged-cell">Merged</th>
            </tr>
          </thead>
          <tbody>
            {visibleFieldNames.length === 0 ? (
              <tr>
                <td className="dup-field" colSpan={columnCount}>
                  All fields are identical.
                </td>
              </tr>
            ) : visibleFieldNames.map((name) => {
              const differs = rowDiffers(name);
              const counts = new Map<string, number>();
              for (const source of plan.sources) {
                const cellValue = (source.fields[name] || "").trim();
                if (cellValue) {
                  counts.set(cellValue, (counts.get(cellValue) || 0) + 1);
                }
              }
              return (
                <tr
                  key={name}
                  className={`${differs ? "differs" : "same"}${LONG_FIELDS.has(name) ? " long-field" : ""}`}
                >
                  <td
                    className={`dup-field${differs ? " differs" : ""}`}
                    title={differs ? "Values differ" : undefined}
                  >
                    {name}
                  </td>
                  {plan.sources.map((source) => {
                    const value = (source.fields[name] || "").trim();
                    const selected = fieldSource[name] === source.key;
                    const distinct =
                      differs && value !== "" && counts.get(value) === 1;
                    return (
                      <td key={source.key}>
                        {value ? (
                          <button
                            type="button"
                            className={`dup-cell-btn${selected ? " selected" : ""}${distinct ? " distinct" : ""}`}
                            title={value}
                            onClick={() => pickField(name, value, source.key)}
                          >
                            {value}
                          </button>
                        ) : (
                          <span className="dup-cell-btn empty">—</span>
                        )}
                      </td>
                    );
                  })}
                  {latestFields &&
                    (() => {
                      const value = (latestFields[name] || "").trim();
                      const selected = fieldSource[name] === LOOKUP_ID;
                      return (
                        <td>
                          {value ? (
                            <button
                              type="button"
                              className={`dup-cell-btn${selected ? " selected" : ""}`}
                              title={value}
                              onClick={() => pickField(name, value, LOOKUP_ID)}
                            >
                              {value}
                            </button>
                          ) : (
                            <span className="dup-cell-btn empty">—</span>
                          )}
                        </td>
                      );
                    })()}
                  <td className="dup-merged-cell">
                    {LONG_FIELDS.has(name) ? (
                      <div className="dup-merge-control">
                        <textarea
                          rows={3}
                          value={fieldValues[name] ?? ""}
                          onChange={(event) => setField(name, event.target.value)}
                        />
                      </div>
                    ) : (
                      <input
                        value={fieldValues[name] ?? ""}
                        onChange={(event) => setField(name, event.target.value)}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="dup-section">
        <h3>Files</h3>
        <div className="dup-section-actions">
          <button
            className="btn btn-small"
            onClick={() => setSelectedFiles(new Set(allFileIds))}
          >
            All
          </button>
          <button className="btn btn-small" onClick={() => setSelectedFiles(new Set())}>
            None
          </button>
        </div>
        <div className="dup-files">
          {plan.sources.map((source) => (
            <div key={source.key} className="dup-file-group">
              <div className="dup-file-source">{source.key}</div>
              {source.files.length === 0 ? (
                <div className="dup-file-empty">No files</div>
              ) : (
                source.files.map((file) => {
                  const id = fileId(source.key, file.name);
                  return (
                    <label key={id} className="dup-file">
                      <input
                        type="checkbox"
                        checked={selectedFiles.has(id)}
                        onChange={() => toggleFile(id)}
                      />
                      <span>{file.display_name || file.name}</span>
                      <span className="dup-file-size">
                        {file.name} · {formatSize(file.size)}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          ))}
        </div>
      </div>

      {totals && (
        <div className="dup-section">
          <h3>AI data</h3>
          <div className="dup-ai">
            {(
              [
                ["translate", "Translations", totals.translate],
                ["summary", "Summary", totals.summary],
                ["interpret", "Interpretation", totals.interpret],
                ["chat", `Chat (${totals.chat} msg)`, totals.chat > 0],
                ["annotations", `PDF annotations (${totals.annotations})`, totals.annotations > 0],
                ["pdf_notes", `PDF notes (${totals.pdf_notes})`, totals.pdf_notes > 0],
              ] as const
            ).map(([key, label, available]) => (
              <label key={key} className={available ? undefined : "unavailable"}>
                <input
                  type="checkbox"
                  checked={aiOptions[key]}
                  disabled={!available}
                  onChange={(event) =>
                    setAiOptions((prev) => ({ ...prev, [key]: event.target.checked }))
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      )}

      {message && <div className="dialog-error">{message}</div>}

      <div className="dup-actions">
        {dismissed ? (
          onRestore && (
            <button className="btn btn-small" onClick={onRestore}>
              Restore to pending
            </button>
          )
        ) : (
          <>
            {onDismiss && (
              <button
                className="btn btn-small btn-cancel"
                onClick={onDismiss}
                disabled={busy}
              >
                Not a duplicate
              </button>
            )}
            <button
              className="btn btn-small"
              disabled={busy || (needsConfirmation && !confirmed)}
              onClick={createMerged}
            >
              {busy ? "Merging..." : "Create merged entry"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
