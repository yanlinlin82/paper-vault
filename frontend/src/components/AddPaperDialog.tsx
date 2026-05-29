import { useState, useEffect, useRef } from "react";
import type { Paper } from "../types";
import { lookupPaper, createPaper } from "../api";
import Tabs from "./Tabs";

interface Props {
  onClose: () => void;
  onAdded: (key: string) => void;
}

type Status = "idle" | "loading" | "preview" | "saving" | "error";

const MAX_AUTHORS = 3;

function truncateAuthors(author: string): string {
  const parts = author.split(" and ");
  if (parts.length <= MAX_AUTHORS) return author;
  return parts.slice(0, MAX_AUTHORS).join(" and ") + " et al.";
}

export default function AddPaperDialog({ onClose, onAdded }: Props) {
  const [idInput, setIdInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [preview, setPreview] = useState<Paper | null>(null);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Keep refs so global key handler always sees the latest values
  const statusRef = useRef(status);
  statusRef.current = status;
  const previewRef = useRef(preview);
  previewRef.current = preview;

  // Lock body scroll while dialog is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Trap Tab focus within the dialog
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;

      const focusable = dialog.querySelectorAll<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    dialog.addEventListener("keydown", handleTab);
    return () => dialog.removeEventListener("keydown", handleTab);
  }, []);

  const handleLookup = async () => {
    const raw = idInput.trim();
    if (!raw) return;

    setStatus("loading");
    setError("");
    setPreview(null);

    try {
      const result = await lookupPaper(raw);
      setPreview(result);
      setStatus("preview");
      // After lookup, move focus to Add to library button
      // so pressing Enter triggers add, not another lookup
      addButtonRef.current?.focus();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Lookup failed");
      setStatus("error");
      // Defer focus until React has committed the state update
      // (input was disabled during loading)
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  };

  const handleAdd = async () => {
    if (!preview) return;
    setStatus("saving");
    setError("");

    try {
      const result = await createPaper({
        key: preview.key,
        entry_type: preview.entry_type,
        fields: {
          title: preview.title || "",
          author: preview.author || "",
          year: preview.year || "",
          journal: preview.journal || "",
          doi: preview.doi || "",
          url: preview.url || "",
          volume: preview.volume || "",
          number: preview.number || "",
          pages: preview.pages || "",
          publisher: preview.publisher || "",
          abstract: preview.abstract || "",
        },
        raw_bib: preview.raw_bib,
        download_pdf: true,
      });
      onAdded(result.key);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to save paper");
      setStatus("preview");
    }
  };

  const handleAddRef = useRef(handleAdd);
  handleAddRef.current = handleAdd;

  // Global keyboard handler
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Enter") {
        // Input focused: input's own handler does lookup
        if (document.activeElement === inputRef.current) return;

        // Button focused: browser fires click, onClick is sufficient
        if (document.activeElement?.tagName === "BUTTON") return;

        // Otherwise: Enter triggers add when preview is shown
        if (statusRef.current === "preview" && previewRef.current) {
          e.preventDefault();
          handleAddRef.current();
        }
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [onClose]);

  // Input Enter: always triggers a new lookup
  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (status !== "loading" && status !== "saving") {
        handleLookup();
      }
    }
    if (e.key === "Escape") {
      onClose();
    }
  };

  const canLookup =
    idInput.trim().length > 0 && status !== "loading" && status !== "saving";
  const showPreview = status === "preview" && preview !== null;

  return (
    <div className="dialog-overlay">
      <div
        className="dialog"
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>Add Paper</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="dialog-body">
          {/* ID input */}
          <label className="dialog-label">
            DOI, arXiv ID, PMID, PMCID, or paper URL
          </label>
          <div className="dialog-input-row">
            <input
              ref={inputRef}
              type="text"
              className="dialog-input"
              placeholder="e.g. 10.1000/xyz123, 2101.12345, or https://arxiv.org/abs/2510.04950"
              value={idInput}
              onChange={(e) => setIdInput(e.target.value)}
              onKeyDown={handleInputKeyDown}
              disabled={status === "loading" || status === "saving"}
              autoFocus
            />
            <button
              className="btn btn-primary"
              onClick={handleLookup}
              disabled={!canLookup}
            >
              {status === "loading" && <span className="spinner" />}
              {status === "loading" ? "Looking up..." : "Look up"}
            </button>
          </div>

          {error && <div className="dialog-error">{error}</div>}

          {/* Preview panel */}
          {showPreview && (
            <>
              <Tabs
                tabs={[
                  {
                    id: "preview",
                    label: "Preview",
                    content: (
                      <div className="dialog-preview">
                        <div className="detail-section">
                          <div className="detail-field">
                            <span className="field-label">Key</span>
                            <span className="field-value">{preview.key}</span>
                          </div>
                          <div className="detail-field">
                            <span className="field-label">Title</span>
                            <span className="field-value">
                              {preview.title || "(no title)"}
                            </span>
                          </div>
                          <div className="detail-field">
                            <span className="field-label">Author</span>
                            <span className="field-value">
                              {preview.author
                                ? truncateAuthors(preview.author)
                                : "(no authors)"}
                            </span>
                          </div>
                          <div className="detail-field">
                            <span className="field-label">Year</span>
                            <span className="field-value">
                              {preview.year || "(no year)"}
                            </span>
                          </div>
                          <div className="detail-field">
                            <span className="field-label">Journal</span>
                            <span className="field-value">
                              {preview.journal || "(no journal)"}
                            </span>
                          </div>
                          <div className="detail-field">
                            <span className="field-label">Type</span>
                            <span className="field-value">
                              {preview.entry_type}
                            </span>
                          </div>
                          {preview.doi && (
                            <div className="detail-field">
                              <span className="field-label">DOI</span>
                              <span className="field-value">{preview.doi}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ),
                  },
                  {
                    id: "bibtex",
                    label: "BibTeX",
                    content: (
                      <pre className="detail-bibtex">{preview.raw_bib}</pre>
                    ),
                  },
                ]}
              />
            </>
          )}

          {/* Add to library button (visible during preview and saving) */}
          {preview !== null && (
            <div className="dialog-actions">
              <button
                ref={addButtonRef}
                className="btn btn-primary"
                onClick={handleAdd}
                disabled={status === "saving"}
                autoFocus
              >
                {status === "saving" && <span className="spinner" />}
                {status === "saving" ? "Adding..." : "Add to library"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
