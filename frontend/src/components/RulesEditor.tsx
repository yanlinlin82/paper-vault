import { useCallback, useEffect, useState } from "react";
import type { InboxRule } from "../types";
import {
  createInboxRule,
  deleteInboxRule,
  fetchInboxRules,
} from "../api";
import "./RulesEditor.css";

const RULE_TYPES = [
  { value: "keyword", label: "Keyword" },
  { value: "author", label: "Author" },
  { value: "affiliation", label: "Affiliation" },
  { value: "journal", label: "Journal" },
  { value: "cite", label: "Citation" },
];

export default function RulesEditor({ onBack }: { onBack: () => void }) {
  const [rules, setRules] = useState<InboxRule[]>([]);
  const [loading, setLoading] = useState(true);

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createType, setCreateType] = useState("keyword");
  const [createValue, setCreateValue] = useState("");
  const [createLabelName, setCreateLabelName] = useState("");
  const [createMemo, setCreateMemo] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editType, setEditType] = useState("");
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

  const startEdit = (rule: InboxRule) => {
    setEditingId(rule.id);
    setEditType(rule.type);
    setEditValue(rule.value);
    setEditLabelName(rule.label_name);
    setEditMemo(rule.memo);
    setShowCreateForm(false);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const saveEdit = async (id: number) => {
    if (!editValue.trim()) return;
    // To edit, we delete and re-create (simple approach)
    try {
      await deleteInboxRule(id);
      await createInboxRule({
        type: editType,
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
        type: createType,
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

  return (
    <div className="rules-page">
      {/* Header */}
      <div className="rules-header">
        <button className="btn btn-outline rules-back-btn" onClick={onBack}>
          &larr; Back to Inbox
        </button>
        <h2 className="rules-title">Inbox Rules</h2>
        <div className="rules-header-actions">
          <span className="rules-count">{rules.length} rules</span>
          <button
            className="btn btn-primary"
            onClick={() => {
              setShowCreateForm(!showCreateForm);
              setEditingId(null);
            }}
          >
            {showCreateForm ? "Cancel" : "+ New Rule"}
          </button>
        </div>
      </div>

      {/* Create form */}
      {showCreateForm && (
        <div className="rules-create-card">
          <form onSubmit={handleCreate}>
            <div className="rules-form-row">
              <select
                className="form-select"
                value={createType}
                onChange={(e) => setCreateType(e.target.value)}
              >
                {RULE_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="form-input"
                placeholder="Value (e.g. machine learning)"
                value={createValue}
                onChange={(e) => setCreateValue(e.target.value)}
              />
            </div>
            <div className="rules-form-row">
              <input
                type="text"
                className="form-input"
                placeholder="Label name (optional)"
                value={createLabelName}
                onChange={(e) => setCreateLabelName(e.target.value)}
              />
              <input
                type="text"
                className="form-input"
                placeholder="Memo (optional)"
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
          {rules.length === 0 ? (
            <div className="empty-state">
              <p>No rules defined</p>
              <p className="empty-hint">Click "+ New Rule" to add one</p>
            </div>
          ) : (
            <div className="rules-table">
              <div className="rules-table-header">
                <span className="rules-col-type">Type</span>
                <span className="rules-col-value">Value</span>
                <span className="rules-col-label">Label</span>
                <span className="rules-col-memo">Memo</span>
                <span className="rules-col-time">Created</span>
                <span className="rules-col-actions">Actions</span>
              </div>
              {rules.map((rule) => (
                <div key={rule.id} className="rules-table-row">
                  {editingId === rule.id ? (
                    /* Edit mode */
                    <>
                      <span className="rules-col-type">
                        <select
                          className="form-select form-select-sm"
                          value={editType}
                          onChange={(e) => setEditType(e.target.value)}
                        >
                          {RULE_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </span>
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
                        {new Date(rule.created_at).toLocaleDateString()}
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
                      <span className="rules-col-type">
                        <span className={`rules-type-badge rules-type-${rule.type}`}>
                          {rule.type}
                        </span>
                      </span>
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
                        {new Date(rule.created_at).toLocaleDateString()}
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
                              window.confirm(
                                `Delete rule "${rule.value}"?`,
                              )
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
