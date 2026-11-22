import { useState } from "react";

import type { FileInfo } from "../types";
import { formatSize } from "../paperDetailUtils";

export interface FileMetaPatch {
  display_name: string;
  description?: string;
}

export interface FileListProps {
  files: FileInfo[];
  /** File currently shown in the left viewer, highlighted in the list. */
  activeFile: string | null;
  onSelect: (name: string) => void;
  onSaveMeta: (name: string, patch: FileMetaPatch) => Promise<void>;
  onShowFile: (name: string) => void;
  onOpen: (name: string) => void;
  onSetDefault: (name: string) => void;
  onMove: (index: number, delta: 1 | -1) => void;
  onDelete: (name: string) => Promise<void>;
}

/** Short tag shown before the file name: PDF / IMG / ZIP / FILE. */
export function fileTypeLabel(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "PDF";
  if (name.match(/\.(png|jpg|jpeg|gif|webp)$/i)) return "IMG";
  if (lower.endsWith(".zip")) return "ZIP";
  return "FILE";
}

/**
 * The Files tab: one row per attached file, with inline rename, description
 * editing, reordering, default-PDF promotion and two-step delete.
 *
 * Editing and delete-confirmation state stay here; every mutation goes
 * through the injected callbacks so the parent keeps ownership of the API
 * calls and the subsequent refresh.
 */
export default function FileList({
  files,
  activeFile,
  onSelect,
  onSaveMeta,
  onShowFile,
  onOpen,
  onSetDefault,
  onMove,
  onDelete,
}: FileListProps) {
  const [editingName, setEditingName] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  if (files.length === 0) {
    return <p className="detail-empty-hint">No files yet.</p>;
  }

  const startEdit = (file: FileInfo) => {
    setEditingName(file.name);
    setDisplayName(file.display_name || file.name);
    setDescription(file.description || "");
  };

  const saveEdit = async () => {
    if (!editingName) return;
    const name = displayName.trim() || editingName;
    try {
      await onSaveMeta(editingName, {
        display_name: name,
        description: description || undefined,
      });
    } finally {
      setEditingName(null);
    }
  };

  const confirmDeleteFile = async (name: string) => {
    try {
      await onDelete(name);
      setConfirmDelete(null);
    } catch {
      // Keep the confirmation visible so the user can retry; the parent logs.
    }
  };

  return (
    <ul className="detail-files">
      {files.map((file, index) => {
        const isFirst = index === 0;
        const isLast = index === files.length - 1;
        const isPdf = file.name.toLowerCase().endsWith(".pdf");

        return (
          <li
            key={file.name}
            className={`detail-file-item${activeFile === file.name ? " detail-file-item--viewing" : ""}`}
          >
            <div className="detail-file-info">
              {editingName === file.name ? (
                <div className="detail-file-edit">
                  <div className="detail-file-edit-row">
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveEdit();
                        if (e.key === "Escape") setEditingName(null);
                      }}
                      autoFocus
                    />
                  </div>
                  <div className="detail-file-edit-row">
                    <textarea
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Brief description of this file..."
                      rows={2}
                    />
                  </div>
                  <div className="detail-file-edit-actions">
                    <button
                      className="btn btn-small btn-cancel"
                      onClick={() => setEditingName(null)}
                    >
                      Cancel
                    </button>
                    <button className="btn btn-small" onClick={saveEdit}>
                      Save
                    </button>
                  </div>
                </div>
              ) : (
                <div className="detail-file-body">
                  <span className="detail-file-type">
                    {fileTypeLabel(file.name)}
                  </span>
                  <div className="detail-file-meta">
                    <a
                      href="#"
                      className="detail-file-link"
                      onClick={(e) => {
                        e.preventDefault();
                        onSelect(file.name);
                      }}
                    >
                      <span className="detail-file-name">
                        {file.display_name || file.name}
                      </span>
                    </a>
                    <span className="detail-file-filename">{file.name}</span>
                    <span className="file-size">{formatSize(file.size)}</span>
                    <div className="detail-file-badges">
                      {isPdf && isFirst && (
                        <span className="detail-file-badge badge-body">
                          Default
                        </span>
                      )}
                      {activeFile === file.name && (
                        <span className="detail-file-badge badge-viewing">
                          Viewing
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {file.description && (
              <div className="detail-file-desc">{file.description}</div>
            )}

            {editingName !== file.name && (
              <div className="detail-file-actions">
                <span className="detail-file-actions-group">
                  <button
                    className="btn btn-small"
                    title="Rename"
                    onClick={() => startEdit(file)}
                  >
                    Rename
                  </button>
                  <button
                    className="btn btn-small"
                    title="Show in folder"
                    onClick={() => onShowFile(file.name)}
                  >
                    Show file
                  </button>
                  <button
                    className="btn btn-small"
                    title="Open in new tab"
                    onClick={() => onOpen(file.name)}
                  >
                    Open
                  </button>
                  {isPdf && !isFirst && (
                    <button
                      className="btn btn-small"
                      title="Set as default PDF for left panel"
                      onClick={() => onSetDefault(file.name)}
                    >
                      Set as default
                    </button>
                  )}
                </span>
                <span className="detail-file-actions-sep" />
                <span className="detail-file-actions-group">
                  <button
                    className="btn btn-small"
                    title="Move up"
                    disabled={isFirst}
                    onClick={() => onMove(index, -1)}
                  >
                    Up
                  </button>
                  <button
                    className="btn btn-small"
                    title="Move down"
                    disabled={isLast}
                    onClick={() => onMove(index, 1)}
                  >
                    Down
                  </button>
                </span>
                {confirmDelete === file.name ? (
                  <span className="detail-file-confirm-delete">
                    <button
                      className="btn btn-small btn-danger"
                      onClick={() => {
                        void confirmDeleteFile(file.name);
                      }}
                    >
                      Confirm
                    </button>
                    <button
                      className="btn btn-small btn-cancel"
                      onClick={() => setConfirmDelete(null)}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    className="btn btn-small btn-danger"
                    title="Delete file"
                    onClick={() => setConfirmDelete(file.name)}
                  >
                    Delete
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
