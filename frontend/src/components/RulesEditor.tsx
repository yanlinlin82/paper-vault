import { useCallback, useEffect, useState } from "react";
import type { InboxRule } from "../types";
import {
  createInboxRule,
  deleteInboxRule,
  fetchInboxRules,
  updateInboxRule,
} from "../api";
import "./RulesEditor.css";

const RULE_TABS = [
  { type: "keyword", label: "Keyword", icon: "K" },
  { type: "author", label: "Author", icon: "A" },
  { type: "affiliation", label: "Affiliation", icon: "F" },
  { type: "journal", label: "Journal", icon: "J" },
  { type: "cite", label: "Citation", icon: "C" },
] as const;

interface TypeHelp {
  valuePlaceholder: string;
  valueHint: string;
  labelHint: string;
  memoHint: string;
  supportsMultiple: boolean;
}

const TYPE_HELP: Record<string, TypeHelp> = {
  keyword: {
    valuePlaceholder: 'e.g. "deep learning" AND CRISPR',
    valueHint:
      "Matches in title, abstract, and keywords. Use AND, OR, and quotes for advanced queries (case-insensitive).",
    labelHint: "Label applied to matched papers (optional).",
    memoHint: "Optional notes about this keyword rule.",
    supportsMultiple: false,
  },
  author: {
    valuePlaceholder: "e.g. Zhang Wei",
    valueHint:
      "Enter the author's name in any order (e.g. 'Wei Zhang' or 'Zhang Wei'). Middle names are ignored — only first and last name are matched.",
    labelHint: "Label applied to matched papers (optional).",
    memoHint:
      "Chinese name (中文名), e.g. 张伟. Displayed for reference; not used for matching.",
    supportsMultiple: false,
  },
  affiliation: {
    valuePlaceholder: "e.g. Broad Institute",
    valueHint:
      "One affiliation per rule. Supports * as wildcard. Add multiple rules for different spellings of the same institution.",
    labelHint: "Label applied to matched papers (optional).",
    memoHint: "Optional notes about this affiliation rule.",
    supportsMultiple: true,
  },
  journal: {
    valuePlaceholder: "e.g. Nature Biotechnology",
    valueHint:
      "Use the full journal name as it appears in PubMed (journal title, not ISO abbreviation).",
    labelHint: "Label applied to matched papers (optional).",
    memoHint: "Optional notes about this journal rule.",
    supportsMultiple: false,
  },
  cite: {
    valuePlaceholder: "e.g. 35048143 or 10.1038/s41587-022-01234-5",
    valueHint:
      "Track by PMID or DOI. Matches articles that reference this publication in their reference list.",
    labelHint: "Label applied to matched papers (optional).",
    memoHint: "Optional notes about this citation rule.",
    supportsMultiple: false,
  },
};

export default function RulesEditor({ onBack }: { onBack?: () => void }) {
  const [rules, setRules] = useState<InboxRule[]>([]);
  const [loading, setLoading] = useState(true);

  // Active tab
  const [activeTab, setActiveTab] = useState("keyword");

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createValue, setCreateValue] = useState("");
  const [createLabelName, setCreateLabelName] = useState("");
  const [createMemo, setCreateMemo] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editLabelName, setEditLabelName] = useState("");
  const [editMemo, setEditMemo] = useState("");

  // Delete confirmation
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchInboxRules();
      setRules(data.items);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const filteredRules = rules.filter((r) => r.type === activeTab);

  const startCreate = () => {
    setEditingId(null);
    setCreateValue("");
    setCreateLabelName("");
    setCreateMemo("");
    setCreateError(null);
    setShowCreateForm((v) => !v);
  };

  const startEdit = (rule: InboxRule) => {
    setShowCreateForm(false);
    setEditingId(rule.id);
    setEditValue(rule.value);
    setEditLabelName(rule.label_name);
    setEditMemo(rule.memo);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const saveEdit = async (id: number) => {
    if (!editValue.trim()) return;
    try {
      await updateInboxRule(id, {
        type: activeTab,
        value: editValue.trim(),
        label_name: editLabelName.trim(),
        memo: editMemo.trim(),
      });
      setEditingId(null);
      await loadRules();
    } catch (err) {
      console.error("Failed to save rule:", err);
    }
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      await deleteInboxRule(id);
      setRules((prev) => prev.filter((r) => r.id !== id));
    } catch {
      // ignore
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!createValue.trim()) {
      setCreateError("Value is required.");
      return;
    }
    setCreateSubmitting(true);
    try {
      await createInboxRule({
        type: activeTab,
        value: createValue.trim(),
        label_name: createLabelName.trim(),
        memo: createMemo.trim(),
      });
      setCreateValue("");
      setCreateLabelName("");
      setCreateMemo("");
      setShowCreateForm(false);
      await loadRules();
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to create rule",
      );
    } finally {
      setCreateSubmitting(false);
    }
  };

  const help = TYPE_HELP[activeTab] || TYPE_HELP.keyword;

  return (
    <div className="rules-page">
      {/* Header */}
      <div className="rules-header">
        {onBack ? (
          <button className="btn btn-outline rules-back-btn" onClick={onBack}>
            &larr; Back to Inbox
          </button>
        ) : (
          <div />
        )}
        <h2 className="rules-title">Inbox Rules</h2>
        <div className="rules-header-actions">
          <span className="rules-count">{filteredRules.length} rules</span>
          <button className="btn btn-primary" onClick={startCreate}>
            {showCreateForm ? "Cancel" : "+ New Rule"}
          </button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="rules-tab-bar">
        {RULE_TABS.map((tab) => (
          <button
            key={tab.type}
            className={`rules-tab ${activeTab === tab.type ? "rules-tab--active" : ""}`}
            onClick={() => {
              setActiveTab(tab.type);
              setShowCreateForm(false);
              setEditingId(null);
            }}
          >
            <span className={`rules-tab-icon rules-type-${tab.type}`}>
              {tab.icon}
            </span>
            <span className="rules-tab-label">{tab.label}</span>
            <span className="rules-tab-count">
              {rules.filter((r) => r.type === tab.type).length}
            </span>
          </button>
        ))}
      </div>

      {/* Type hint bar */}
      <div className="rules-hint-bar">
        <span className="rules-hint-icon">&#9432;</span>
        <span className="rules-hint-text">{help.valueHint}</span>
      </div>

      {/* Create form */}
      {showCreateForm && (
        <div className="rules-create-card">
          <form onSubmit={handleCreate}>
            <div className="rules-form-row">
              <input
                type="text"
                className="form-input"
                placeholder={help.valuePlaceholder}
                value={createValue}
                onChange={(e) => setCreateValue(e.target.value)}
                autoFocus
              />
            </div>
            <div className="rules-form-row">
              <input
                type="text"
                className="form-input"
                placeholder={help.labelHint}
                value={createLabelName}
                onChange={(e) => setCreateLabelName(e.target.value)}
              />
              <input
                type="text"
                className="form-input"
                placeholder={help.memoHint}
                value={createMemo}
                onChange={(e) => setCreateMemo(e.target.value)}
              />
            </div>
            {createError && <div className="error-message">{createError}</div>}
            <div className="rules-form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createSubmitting}
              >
                {createSubmitting ? "Adding..." : "Add Rule"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Loading */}
      {loading && <div className="loading">Loading rules...</div>}

      {/* Rules table */}
      {!loading && (
        <div className="rules-table-wrapper">
          {filteredRules.length === 0 && !showCreateForm ? (
            <div className="empty-state">
              <p>No {activeTab} rules defined</p>
              <p className="empty-hint">Click "+ New Rule" to add one</p>
            </div>
          ) : (
            <div className="rules-table">
              <div className="rules-table-header">
                <span className="rules-col-value">Value</span>
                <span className="rules-col-label">Label</span>
                <span className="rules-col-memo">Memo</span>
                <span className="rules-col-time">Updated</span>
                <span className="rules-col-actions">Actions</span>
              </div>
              {filteredRules.map((rule) => (
                <div key={rule.id} className="rules-table-row">
                  {editingId === rule.id ? (
                    /* Edit mode */
                    <>
                      <span className="rules-col-value">
                        <input
                          type="text"
                          className="form-input form-input-sm"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                        />
                      </span>
                      <span className="rules-col-label">
                        <input
                          type="text"
                          className="form-input form-input-sm"
                          value={editLabelName}
                          onChange={(e) => setEditLabelName(e.target.value)}
                          placeholder="-"
                        />
                      </span>
                      <span className="rules-col-memo">
                        <input
                          type="text"
                          className="form-input form-input-sm"
                          value={editMemo}
                          onChange={(e) => setEditMemo(e.target.value)}
                          placeholder="-"
                        />
                      </span>
                      <span className="rules-col-time">
                        {rule.updated_at
                          ? new Date(rule.updated_at).toLocaleDateString()
                          : new Date(rule.created_at).toLocaleDateString()}
                      </span>
                      <span className="rules-col-actions">
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => saveEdit(rule.id)}
                        >
                          Save
                        </button>
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={cancelEdit}
                        >
                          Cancel
                        </button>
                      </span>
                    </>
                  ) : (
                    /* Display mode */
                    <>
                      <span className="rules-col-value rules-value-text">
                        {rule.value}
                      </span>
                      <span className="rules-col-label">
                        {rule.label_name || (
                          <span className="rules-muted">-</span>
                        )}
                      </span>
                      <span className="rules-col-memo">
                        {rule.memo || <span className="rules-muted">-</span>}
                      </span>
                      <span className="rules-col-time">
                        {rule.updated_at
                          ? new Date(rule.updated_at).toLocaleDateString()
                          : new Date(rule.created_at).toLocaleDateString()}
                      </span>
                      <span className="rules-col-actions">
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={() => startEdit(rule)}
                        >
                          Edit
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => {
                            if (
                              window.confirm(`Delete rule "${rule.value}"?`)
                            ) {
                              handleDelete(rule.id);
                            }
                          }}
                          disabled={deletingId === rule.id}
                        >
                          {deletingId === rule.id ? "..." : "Delete"}
                        </button>
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
