import { useEffect, useState } from "react";
import { locatePaper } from "../api";
import type { Paper } from "../types";

interface Props {
  onClose: () => void;
  onFound: (paper: Paper) => void;
}

/** Accepts a PMID ("12345678", "PMID:12345678") or a DOI. */
function parseIdentifier(raw: string): { pmid?: string; doi?: string } {
  const trimmed = raw.trim();
  const barePmid = trimmed.replace(/^pmid:\s*/i, "");
  if (/^\d{6,}$/.test(barePmid)) {
    return { pmid: barePmid };
  }
  return { doi: trimmed.replace(/^doi:\s*/i, "") };
}

/** Dialog to open a library paper by its PMID or DOI. */
export default function LocateDialog({ onClose, onFound }: Props) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = value.trim();
    if (!query || busy) return;

    setBusy(true);
    setError("");
    try {
      const paper = await locatePaper(parseIdentifier(query));
      if (!paper) {
        setError("No paper with this PMID/DOI is in the library.");
        return;
      }
      onFound(paper);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Lookup failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog locate-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <h2>Locate paper</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <form className="dialog-body" onSubmit={handleSubmit}>
          <label className="dialog-label">
            PMID or DOI of a paper in the library
          </label>
          <div className="dialog-input-row">
            <input
              type="text"
              className="dialog-input"
              placeholder="e.g. 25532226 or 10.1000/xyz123"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              disabled={busy}
              autoFocus
            />
          </div>
          {error && <div className="ai-panel-error">{error}</div>}
          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "8px",
              marginTop: "16px",
            }}
          >
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !value.trim()}
            >
              {busy ? "Searching…" : "Locate"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
