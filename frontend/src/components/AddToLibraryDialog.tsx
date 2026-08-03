import { useEffect, useRef, useState } from "react";
import type { InboxEntry } from "../types";
import { fetchInboxEntryLabels } from "../api";
import { labelColorClass } from "../labelColors";

interface Props {
  entry: InboxEntry;
  /** Called when the user confirms. Resolves on success (dialog closes). */
  onConfirm: (note: string) => Promise<void>;
  onClose: () => void;
}

export default function AddToLibraryDialog({
  entry,
  onConfirm,
  onClose,
}: Props) {
  const [labels, setLabels] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Load the labels that will be carried over to the library record
  useEffect(() => {
    fetchInboxEntryLabels(entry.id)
      .then(setLabels)
      .catch(() => setLabels([]));
  }, [entry.id]);

  // Auto-focus the note input; Escape closes the dialog
  useEffect(() => {
    textareaRef.current?.focus();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const handleConfirm = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onConfirm(note);
    } finally {
      setSaving(false);
    }
  };

  const authors = (entry.authors || "").split("\n")[0] || "";

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog add-to-library-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>Add to Library</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="dialog-body">
          {/* Paper info */}
          <div className="atl-paper-info">
            <div className="atl-paper-title">{entry.title || "Untitled"}</div>
            {(authors || entry.pub_year || entry.journal) && (
              <div className="atl-paper-meta">
                {authors && <span>{authors}</span>}
                {entry.pub_year && <span>{entry.pub_year}</span>}
                {entry.journal && (
                  <span className="atl-paper-journal">{entry.journal}</span>
                )}
              </div>
            )}
            {(entry.pmid || entry.doi) && (
              <div className="atl-paper-ids">
                {entry.pmid && <span>PMID: {entry.pmid}</span>}
                {entry.doi && <span>DOI: {entry.doi}</span>}
              </div>
            )}
          </div>

          {/* Labels carried over */}
          {labels.length > 0 && (
            <div className="atl-labels">
              <label className="dialog-label">
                Inbox labels (carried over to this record)
              </label>
              <div className="lib-labels-row">
                {labels.map((lb) => (
                  <span
                    key={lb}
                    className={`item-label-badge ${labelColorClass(lb)}`}
                  >
                    {lb}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Reason note */}
          <label className="dialog-label" htmlFor="atl-note">
            Reason for adding (saved as Notes)
          </label>
          <textarea
            id="atl-note"
            ref={textareaRef}
            className="dialog-input atl-note-input"
            placeholder="e.g. Key reference for the background section; direct follow-up to our 2023 work..."
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleConfirm();
              }
            }}
            rows={3}
          />
          <div className="atl-hint">
            <kbd>Enter</kbd> confirm &amp; add · <kbd>Shift</kbd>+
            <kbd>Enter</kbd> new line · <kbd>Esc</kbd> cancel
          </div>
        </div>

        <div className="dialog-actions">
          <button
            className="btn btn-outline"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={handleConfirm}
            disabled={saving}
          >
            {saving ? "Adding..." : "Add to library"}
          </button>
        </div>
      </div>
    </div>
  );
}
