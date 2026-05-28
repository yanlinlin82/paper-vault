import { useState, useEffect, useRef } from "react";
import type { Paper } from "../types";
import { lookupPaper, createPaper } from "../api";

interface Props {
  onClose: () => void;
  onAdded: (key: string) => void;
}

type Status = "idle" | "loading" | "preview" | "saving" | "error";

export default function AddPaperDialog({ onClose, onAdded }: Props) {
  const [idInput, setIdInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [preview, setPreview] = useState<Paper | null>(null);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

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
      // Refocus input so Enter can trigger add
      inputRef.current?.focus();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Lookup failed");
      setStatus("error");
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

  // Global Escape handler
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [onClose]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (status === "idle") {
        handleLookup();
      } else if (status === "preview") {
        handleAdd();
      }
    }
    if (e.key === "Escape") {
      onClose();
    }
  };

  return (
    <div className="dialog-overlay">
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <h2>Add Paper</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>

        {/* ID input */}
        <div className="dialog-body">
          <label className="dialog-label">DOI, arXiv ID, PMID, or PMCID</label>
          <div className="dialog-input-row">
            <input
              ref={inputRef}
              type="text"
              className="dialog-input"
              placeholder="e.g. 10.1000/xyz123 or 2101.12345 or 12345678 or PMC123456"
              value={idInput}
              onChange={(e) => setIdInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={status === "loading" || status === "saving"}
              autoFocus
            />
            <button
              className="btn btn-primary"
              onClick={status === "preview" ? handleAdd : handleLookup}
              disabled={
                !idInput.trim() || status === "loading" || status === "saving"
              }
            >
              {status === "loading"
                ? "Looking up..."
                : status === "saving"
                  ? "Adding..."
                  : status === "preview"
                    ? "Add to library"
                    : "Look up"}
            </button>
          </div>

          {error && <div className="dialog-error">{error}</div>}

          {/* Preview */}
          {preview && status === "preview" && (
            <div className="dialog-preview">
              <div className="detail-section">
                <div className="detail-section-title">Preview</div>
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
                    {preview.author || "(no authors)"}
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
                  <span className="field-value">{preview.entry_type}</span>
                </div>
                {preview.doi && (
                  <div className="detail-field">
                    <span className="field-label">DOI</span>
                    <span className="field-value">{preview.doi}</span>
                  </div>
                )}
              </div>
              <div className="detail-section">
                <div className="detail-section-title">BibTeX</div>
                <pre className="detail-bibtex">{preview.raw_bib}</pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
