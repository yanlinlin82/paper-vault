import { useState, useEffect, useRef } from "react";
import type { Paper } from "../types";
import { extractWebPage, importPdfFile, lookupPaper, createPaper } from "../api";
import { parseAuthors, formatAuthorsDisplay } from "../authorNames";
import { isEditableTarget } from "../keyboard";
import Tabs from "./Tabs";

interface Props {
  onClose: () => void;
  onAdded: (key: string) => void;
}

type Status = "idle" | "loading" | "preview" | "saving" | "error";

const MAX_AUTHORS = 3;

function truncateAuthors(author: string): string {
  // Reuse the shared author-name formatting so the raw `and` string never
  // shows; truncation is handled by formatAuthorsDisplay(max_authors).
  return formatAuthorsDisplay(parseAuthors(author), MAX_AUTHORS);
}

function buildFallbackBibTeX(
  url: string,
  title: string,
  doi?: string,
  author?: string,
  year?: string,
  journal?: string,
): string {
  const key = url
    .replace(/https?:\/\//, "")
    .replace(/[^a-zA-Z0-9]/g, "_")
    .slice(0, 40);
  const fields: string[] = [];
  if (title) fields.push(`  title = {${title}},`);
  if (author) fields.push(`  author = {${author}},`);
  if (year) fields.push(`  year = {${year}},`);
  if (journal) fields.push(`  journal = {${journal}},`);
  if (url) fields.push(`  url = {${url}},`);
  if (doi) fields.push(`  doi = {${doi}},`);
  fields.push(`  howpublished = {\\url{${url}}},`);
  return `@misc{${key},\n${fields.join("\n")}\n}\n`;
}

function generateFallbackKey(url: string): string {
  const clean = url.replace(/https?:\/\//, "").replace(/[^a-zA-Z0-9]/g, "_");
  return clean.slice(0, 40);
}

export default function AddPaperDialog({ onClose, onAdded }: Props) {
  const [mode, setMode] = useState<"lookup" | "pdf">("lookup");
  const [idInput, setIdInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [preview, setPreview] = useState<Paper | null>(null);
  const [candidates, setCandidates] = useState<
    { source: string; label: string; paper: Paper }[] | null
  >(null);
  const [selectedCandidates, setSelectedCandidates] = useState<Set<number>>(
    new Set(),
  );
  const [error, setError] = useState("");
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  const [browserMessage, setBrowserMessage] = useState<string | null>(null);
  const [isFallback, setIsFallback] = useState(false);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfDragActive, setPdfDragActive] = useState(false);
  const [pdfImporting, setPdfImporting] = useState(false);
  const [pdfImportError, setPdfImportError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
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

      // Multiple candidates (e.g. URL page + DOI paper mismatch)
      if ((result as any).candidates) {
        setCandidates((result as any).candidates);
        setSelectedCandidates(new Set([0]));
        setStatus("preview");
        addButtonRef.current?.focus();
        return;
      }

      // Site blocked (403, CAPTCHA, etc.) → show message + Open button,
      // and also offer to add the URL directly as a web page entry
      if ((result as any).requires_browser && (result as any).browser_url) {
        setBrowserUrl((result as any).browser_url);
        setBrowserMessage(
          (result as any).browser_message ||
            "Cannot access this site automatically. " +
              "Open the link in your browser, find the DOI, " +
              'paste it into the input field above, and click "Look up".',
        );
        // Also build a fallback preview so the user can add as web page directly
        const url = (result as any).browser_url;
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
        setIsFallback(true);
        setStatus("preview");
        addButtonRef.current?.focus();
        return;
      }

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

      setPreview(result);
      setCandidates(null);
      setStatus("preview");
      addButtonRef.current?.focus();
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

  const addSingle = async (paper: Paper) => {
    setStatus("saving");
    setError("");
    try {
      const result = await createPaper({
        key: paper.key,
        entry_type: paper.entry_type,
        fields: {
          title: paper.title || "",
          author: paper.author || "",
          year: paper.year || "",
          journal: paper.journal || "",
          doi: paper.doi || "",
          url: paper.url || "",
          volume: paper.volume || "",
          number: paper.number || "",
          pages: paper.pages || "",
          publisher: paper.publisher || "",
          abstract: paper.abstract || "",
        },
        urls: paper.urls ?? (paper.url ? [paper.url] : undefined),
        raw_bib: paper.raw_bib,
        download_pdf: false,
      });
      return result.key;
    } catch (e: unknown) {
      throw e;
    }
  };

  const handleAdd = async () => {
    if (!preview && !candidates) return;
    setStatus("saving");
    setError("");

    try {
      if (candidates) {
        const idx = Array.from(selectedCandidates);
        const papers = idx.map((i) => candidates[i].paper);
        if (papers.length === 0) {
          setError("No items selected");
          setStatus("preview");
          return;
        }
        const keys: string[] = [];
        for (const paper of papers) {
          try {
            const key = await addSingle(paper);
            keys.push(key);
          } catch {
            // skip individual failures
          }
        }
        if (keys.length > 0) {
          onAdded(keys[0]);
        }
      } else if (preview) {
        const key = await addSingle(preview);
        onAdded(key);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to save paper");
      setStatus("preview");
    }
  };

  const handleAddRef = useRef(handleAdd);
  handleAddRef.current = handleAdd;

  const handlePdfImport = async () => {
    if (!pdfFile) return;
    setPdfImporting(true);
    setPdfImportError("");
    try {
      const paper = await importPdfFile(pdfFile);
      onAdded(paper.key);
    } catch (e: unknown) {
      setPdfImportError(e instanceof Error ? e.message : "Failed to import PDF");
      setPdfImporting(false);
    }
  };

  // Global keyboard handler
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Enter") {
        const active = document.activeElement as HTMLElement | null;
        if (active === inputRef.current) return;
        if (active?.tagName === "BUTTON") return;
        // A focused checkbox or text field owns the Enter key.
        if (isEditableTarget(active?.tagName, Boolean(active?.isContentEditable))) {
          return;
        }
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
    (status === "preview" || status === "saving") &&
    (preview !== null || candidates !== null);

  return (
    <div className="dialog-overlay">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-paper-title"
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2 id="add-paper-title">Add Paper</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="dialog-body">
          <div className="dialog-mode-tabs">
            <button
              className={mode === "lookup" ? "active" : ""}
              onClick={() => setMode("lookup")}
            >
              Look up
            </button>
            <button
              className={mode === "pdf" ? "active" : ""}
              onClick={() => setMode("pdf")}
            >
              Import PDF
            </button>
          </div>

          {mode === "lookup" && (
            <>
          {/* ID input */}
          <label className="dialog-label">
            DOI, arXiv ID, PMID, PMCID, or paper URL
          </label>
          <div className="dialog-input-row">
            <input
              ref={inputRef}
              type="text"
              className="dialog-input"
              placeholder="e.g. 10.1000/xyz123, 2101.12345, 31218870 (PMID), or https://arxiv.org/abs/2510.04950"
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
              <div className="browser-verify-buttons">
                <button
                  className="btn btn-primary"
                  onClick={handleOpenBrowser}
                  autoFocus
                >
                  Open in browser
                </button>
                <button className="btn btn-outline" onClick={handleAddAsUrl}>
                  Add as web page
                </button>
              </div>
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
              {candidates ? (
                <div className="dialog-candidates">
                  <p
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--text-secondary)",
                      marginBottom: "0.5rem",
                    }}
                  >
                    Multiple sources found. Select one or more to add:
                  </p>
                  {candidates.map((c, i) => (
                    <label
                      key={c.source}
                      className="fetch-rule-checkbox"
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "0.4rem",
                        padding: "0.4rem 0.5rem",
                        borderRadius: "4px",
                        cursor: "pointer",
                        marginBottom: "0.25rem",
                        background: selectedCandidates.has(i)
                          ? "var(--bg-selected)"
                          : "transparent",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedCandidates.has(i)}
                        onChange={() => {
                          setSelectedCandidates((prev) => {
                            const next = new Set(prev);
                            if (next.has(i)) next.delete(i);
                            else next.add(i);
                            return next;
                          });
                        }}
                        style={{ marginTop: "0.15rem" }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: "0.85rem",
                            marginBottom: "0.15rem",
                          }}
                        >
                          {c.label}
                        </div>
                        <div
                          style={{
                            fontSize: "0.8rem",
                            color: "var(--text)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {c.paper.title}
                        </div>
                        {c.paper.author && (
                          <div
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--text-secondary)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {formatAuthorsDisplay(parseAuthors(c.paper.author), 1)}
                          </div>
                        )}
                      </div>
                    </label>
                  ))}
                </div>
              ) : (
                (() => {
                  const p = preview!;
                  return (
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
                                  <span className="field-value">{p.key}</span>
                                </div>
                                <div className="detail-field">
                                  <span className="field-label">Title</span>
                                  <span className="field-value">
                                    {p.title || "(no title)"}
                                  </span>
                                </div>
                                {p.url && (
                                  <div className="detail-field">
                                    <span className="field-label">URL</span>
                                    <span className="field-value">
                                      <a
                                        href={p.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        {p.url}
                                      </a>
                                    </span>
                                  </div>
                                )}
                                {p.doi && (
                                  <div className="detail-field">
                                    <span className="field-label">DOI</span>
                                    <span className="field-value">{p.doi}</span>
                                  </div>
                                )}
                                {isFallback && (
                                  <div className="detail-field">
                                    <span className="field-label">Type</span>
                                    <span className="field-value">
                                      Web page
                                    </span>
                                  </div>
                                )}
                                {p.author && (
                                  <div className="detail-field">
                                    <span className="field-label">Author</span>
                                    <span className="field-value">
                                      {truncateAuthors(p.author)}
                                    </span>
                                  </div>
                                )}
                                {p.year && (
                                  <div className="detail-field">
                                    <span className="field-label">Year</span>
                                    <span className="field-value">
                                      {p.year}
                                    </span>
                                  </div>
                                )}
                                {p.journal && (
                                  <div className="detail-field">
                                    <span className="field-label">Journal</span>
                                    <span className="field-value">
                                      {p.journal}
                                    </span>
                                  </div>
                                )}
                                {p.publisher && (
                                  <div className="detail-field">
                                    <span className="field-label">
                                      Publisher
                                    </span>
                                    <span className="field-value">
                                      {p.publisher}
                                    </span>
                                  </div>
                                )}
                                {p.abstract && (
                                  <div className="detail-field detail-abstract">
                                    <span className="field-label">
                                      Abstract
                                    </span>
                                    <span className="field-value">
                                      {p.abstract}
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
                            <pre className="detail-bibtex">{p.raw_bib}</pre>
                          ),
                        },
                      ]}
                    />
                  );
                })()
              )}
            </>
          )}

          {/* Add to library button */}
          {(preview !== null || candidates !== null) && (
            <div className="dialog-actions">
              <button className="btn btn-outline" onClick={onClose}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={handleAdd}
                disabled={
                  status === "saving" ||
                  (candidates !== null && selectedCandidates.size === 0)
                }
                ref={addButtonRef}
              >
                {status === "saving"
                  ? "Adding..."
                  : candidates
                    ? `Add selected (${selectedCandidates.size})`
                    : isFallback
                      ? "Add as web page"
                      : "Add to library"}
              </button>
            </div>
          )}
            </>
          )}

          {mode === "pdf" && (
            <div>
              <label className="dialog-label">PDF file</label>
              <div
                className={`pdf-drop-zone ${pdfDragActive ? "active" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setPdfDragActive(true);
                }}
                onDragLeave={() => setPdfDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setPdfDragActive(false);
                  const file = Array.from(e.dataTransfer.files).find((f) =>
                    f.name.toLowerCase().endsWith(".pdf"),
                  );
                  if (file) {
                    setPdfFile(file);
                    setPdfImportError("");
                  }
                }}
                onClick={() => pdfInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    pdfInputRef.current?.click();
                  }
                }}
              >
                <p className="pdf-drop-zone-text">
                  {pdfFile
                    ? pdfFile.name
                    : "Drag a PDF here, or click to choose a file"}
                </p>
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setPdfFile(f);
                      setPdfImportError("");
                    }
                  }}
                />
              </div>
              <p className="pdf-drop-hint">
                The first page is scanned for a DOI; when found, the paper
                metadata is looked up and verified against the title. If no
                metadata can be matched, the title from the PDF (or the file
                name) is used.
              </p>
              {pdfImportError && (
                <div className="dialog-error">{pdfImportError}</div>
              )}
              <div className="dialog-actions">
                <button className="btn btn-outline" onClick={onClose}>
                  Cancel
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handlePdfImport}
                  disabled={!pdfFile || pdfImporting}
                >
                  {pdfImporting ? "Importing..." : "Import PDF"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
