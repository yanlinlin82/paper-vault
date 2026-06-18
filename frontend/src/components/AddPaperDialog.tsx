import { useState, useEffect, useRef } from "react";
import type { Paper } from "../types";
import { extractWebPage, lookupPaper, createPaper } from "../api";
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

function buildFallbackBibTeX(url: string, title: string, doi?: string): string {
  const key = url
    .replace(/https?:\/\//, "")
    .replace(/[^a-zA-Z0-9]/g, "_")
    .slice(0, 40);
  const fields: string[] = [];
  if (title) fields.push(`  title = {${title}},`);
  if (url) fields.push(`  url = {${url}},`);
  if (doi) fields.push(`  doi = {${doi}},`);
  fields.push(`  howpublished = {\\\\url{${url}}},`);
  return `@misc{${key},\n${fields.join("\n")}\n}\n`;
}

function generateFallbackKey(url: string): string {
  const clean = url.replace(/https?:\/\//, "").replace(/[^a-zA-Z0-9]/g, "_");
  return clean.slice(0, 40);
}

export default function AddPaperDialog({ onClose, onAdded }: Props) {
  const [idInput, setIdInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [preview, setPreview] = useState<Paper | null>(null);
  const [error, setError] = useState("");
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  const [browserMessage, setBrowserMessage] = useState<string | null>(null);
  const [isFallback, setIsFallback] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const statusRef = useRef(status);
  statusRef.current = status;
  const previewRef = useRef(preview);
  previewRef.current = preview;

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Trap Tab focus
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
    setBrowserUrl(null);
    setBrowserMessage(null);
    setIsFallback(false);
    setFallbackFailed(false);

    try {
      const result = await lookupPaper(raw);

      // URL fallback: couldn't look up via CrossRef, but offer to add as web page
      if (result.url_fallback) {
        setIsFallback(true);
        const title = (result as any).title || "";
        const doi = (result as any).doi || "";
        const url = (result as any).url || raw;
        const key = generateFallbackKey(url);
        const rawBib = buildFallbackBibTeX(url, title, doi);
        const fallbackPreview: Paper = {
          key,
          entry_type: "misc",
          title: title || url,
          url,
          doi: doi || undefined,
          raw_bib: rawBib,
          files: [],
          labels: [],
          url_fallback: true,
          url_suggestion: result.url_suggestion,
        };
        setPreview(fallbackPreview);
        setStatus("preview");
        addButtonRef.current?.focus();
        return;
      }

      if (result.requires_browser && result.browser_url) {
        setBrowserUrl(result.browser_url);
        setBrowserMessage(result.browser_message || null);
      }

      setPreview(result);
      setStatus("preview");

      if (!result.requires_browser) {
        addButtonRef.current?.focus();
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : "Lookup failed";
      setError(errMsg);
      setStatus("error");
      // If input looks like a URL, offer fallback to add as web page
      if (raw.startsWith("http://") || raw.startsWith("https://")) {
        setIsFallback(true);
      }
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  };

  const [fallbackFailed, setFallbackFailed] = useState(false);

  const handleExtractInfo = async () => {
    const raw = idInput.trim();
    if (!raw) return;
    const url = raw;

    setStatus("loading");
    setError("");
    setFallbackFailed(false);

    try {
      const pageMeta = await extractWebPage(url);
      const title = pageMeta.title || url;
      const key = pageMeta.key || generateFallbackKey(url);
      const rawBib = buildFallbackBibTeX(url, title, pageMeta.doi);

      const extractedPreview: Paper = {
        key,
        entry_type: "misc",
        title,
        url,
        doi: pageMeta.doi || undefined,
        author: pageMeta.authors?.join(" and "),
        year: pageMeta.date_published
          ? pageMeta.date_published.slice(0, 4)
          : undefined,
        journal: pageMeta.journal || undefined,
        publisher: pageMeta.publisher || undefined,
        abstract: pageMeta.description || undefined,
        raw_bib: rawBib,
        files: [],
        labels: [],
      };
      setPreview(extractedPreview);
      setError("");
      setStatus("preview");
      addButtonRef.current?.focus();
    } catch {
      setError("Failed to extract paper info from the page.");
      setFallbackFailed(true);
      setStatus("error");
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  };

  const handleAddAsUrl = () => {
    const raw = idInput.trim();
    if (!raw) return;
    const url = raw;
    const key = generateFallbackKey(url);
    const rawBib = buildFallbackBibTeX(url, "");
    const fallbackPreview: Paper = {
      key,
      entry_type: "misc",
      title: url,
      url,
      raw_bib: rawBib,
      files: [],
      labels: [],
    };
    setPreview(fallbackPreview);
    setError("");
    setFallbackFailed(false);
    setStatus("preview");
    addButtonRef.current?.focus();
  };

  const handleOpenBrowser = () => {
    if (browserUrl) {
      window.open(browserUrl, "_blank");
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
        if (document.activeElement === inputRef.current) return;
        if (document.activeElement?.tagName === "BUTTON") return;
        if (statusRef.current === "preview" && previewRef.current) {
          e.preventDefault();
          handleAddRef.current();
        }
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [onClose]);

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
  const showPreview =
    (status === "preview" || status === "saving") && preview !== null;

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

          {/* Fallback: extract paper info when URL lookup fails */}
          {status === "error" && isFallback && !fallbackFailed && (
            <div className="dialog-browser-verify">
              <p className="browser-verify-message">
                The URL could not be looked up automatically.
              </p>
              <button
                className="btn btn-primary"
                onClick={handleExtractInfo}
                autoFocus
              >
                Extract paper info
              </button>
            </div>
          )}

          {/* Fallback: add as URL when extraction also fails */}
          {status === "error" && fallbackFailed && (
            <div className="dialog-browser-verify">
              <p className="browser-verify-message">
                Could not extract metadata from the page. You can still add it
                as a URL entry.
              </p>
              <button
                className="btn btn-primary"
                onClick={handleAddAsUrl}
                autoFocus
              >
                Add as URL
              </button>
            </div>
          )}

          {/* Browser verification prompt (CAPTCHA) */}
          {browserUrl && (
            <div className="dialog-browser-verify">
              <p className="browser-verify-message">
                {browserMessage ||
                  "This site requires browser verification. Open the link in your browser to complete the check, then retry the lookup."}
              </p>
              <button
                className="btn btn-primary"
                onClick={handleOpenBrowser}
                autoFocus
              >
                Open in browser
              </button>
            </div>
          )}

          {/* URL fallback notice */}
          {isFallback && preview && preview.url_suggestion && (
            <div className="dialog-browser-verify">
              <p className="browser-verify-message">{preview.url_suggestion}</p>
            </div>
          )}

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
                          {preview.url && (
                            <div className="detail-field">
                              <span className="field-label">URL</span>
                              <span className="field-value">
                                <a
                                  href={preview.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  {preview.url}
                                </a>
                              </span>
                            </div>
                          )}
                          {preview.doi && (
                            <div className="detail-field">
                              <span className="field-label">DOI</span>
                              <span className="field-value">{preview.doi}</span>
                            </div>
                          )}
                          {isFallback && (
                            <div className="detail-field">
                              <span className="field-label">Type</span>
                              <span className="field-value">Web page</span>
                            </div>
                          )}
                          {preview.author && (
                            <div className="detail-field">
                              <span className="field-label">Author</span>
                              <span className="field-value">
                                {truncateAuthors(preview.author)}
                              </span>
                            </div>
                          )}
                          {preview.year && (
                            <div className="detail-field">
                              <span className="field-label">Year</span>
                              <span className="field-value">
                                {preview.year}
                              </span>
                            </div>
                          )}
                          {preview.journal && (
                            <div className="detail-field">
                              <span className="field-label">Journal</span>
                              <span className="field-value">
                                {preview.journal}
                              </span>
                            </div>
                          )}
                          {preview.publisher && (
                            <div className="detail-field">
                              <span className="field-label">Publisher</span>
                              <span className="field-value">
                                {preview.publisher}
                              </span>
                            </div>
                          )}
                          {preview.abstract && (
                            <div className="detail-field detail-abstract">
                              <span className="field-label">Abstract</span>
                              <span className="field-value">
                                {preview.abstract}
                              </span>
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

          {/* Add to library button */}
          {preview !== null && !browserUrl && (
            <div className="dialog-actions">
              <button
                ref={addButtonRef}
                className="btn btn-primary"
                onClick={handleAdd}
                disabled={status === "saving"}
              >
                {status === "saving" && <span className="spinner" />}
                {status === "saving"
                  ? "Adding..."
                  : isFallback
                    ? "Add as web page"
                    : "Add to library"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
