import { useState, useEffect, useCallback } from "react";
import { renderMarkdown } from "../markdown";
import type { Paper } from "../types";
import { translatePaper, fetchAiData } from "../api";
import { doiUrl, normalizePmcid, pmcUrl, pubmedUrl } from "../paperLinks";
import TranslatableTitle from "./TranslatableTitle";

function md(text: string | null | undefined): { __html: string } {
  return { __html: renderMarkdown(text) };
}

function formatAuthorName(name: string): string {
  // BibTeX format is "Last, First" — reverse to "First Last"
  const parts = name.split(",").map((s) => s.trim());
  if (parts.length === 2 && parts[1]) {
    return `${parts[1]} ${parts[0]}`;
  }
  return parts[0] || name;
}

interface Props {
  paper: Paper;
}

export default function PaperAbstract({ paper }: Props) {
  const [transResult, setTransResult] = useState<{
    title: string;
    abstract: string;
  } | null>(
    paper.translated_title || paper.translated_abstract
      ? {
          title: paper.translated_title || "",
          abstract: paper.translated_abstract || "",
        }
      : null,
  );
  const [transLoading, setTransLoading] = useState(false);
  const [transError, setTransError] = useState("");
  const [abstractLang, setAbstractLang] = useState<"en" | "zh">("en");
  const [authorsExpanded, setAuthorsExpanded] = useState(false);

  // Load cached translation on mount / paper change
  useEffect(() => {
    let cancelled = false;
    setTransResult(null);
    setTransLoading(false);
    setTransError("");
    setAbstractLang("en");
    setAuthorsExpanded(false);

    if (paper) {
      fetchAiData(paper.key)
        .then((data) => {
          if (cancelled) return;
          const t = data.translate as
            | { result: { title: string; abstract: string } }
            | undefined;
          if (t?.result) {
            setTransResult(t.result);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [paper?.key]);

  const handleTranslate = useCallback(async () => {
    setTransLoading(true);
    setTransError("");
    try {
      const data = await translatePaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
      });
      setTransResult(data);
    } catch (e: unknown) {
      setTransError(e instanceof Error ? e.message : "Translation failed");
    } finally {
      setTransLoading(false);
    }
  }, [paper]);

  /* ---- Citation line ---- */
  const paperAny = paper as any;
  const pmId = (paperAny.pmid as string | undefined)?.trim() || undefined;
  const pmcId = normalizePmcid(paperAny.pmcid as string | undefined);

  const citationParts: React.ReactNode[] = [];
  const j = paper.journal || paperAny.journaltitle;
  if (j) citationParts.push(<span key="j">{j}</span>);
  if (paper.year) citationParts.push(<span key="y">({paper.year})</span>);
  if (paper.doi) {
    citationParts.push(
      <span key="doi">
        DOI:{" "}
        <a
          href={doiUrl(paper.doi)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {paper.doi}
        </a>
      </span>,
    );
  }
  if (pmId) {
    citationParts.push(
      <span key="pmid">
        PMID:{" "}
        <a
          href={pubmedUrl(pmId)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {pmId}
        </a>
      </span>,
    );
  }
  if (pmcId) {
    citationParts.push(
      <span key="pmcid">
        PMCID:{" "}
        <a
          href={pmcUrl(pmcId)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {pmcId}
        </a>
      </span>,
    );
  }

  const citationLine =
    citationParts.length > 0
      ? citationParts.reduce((prev, curr) => (
          <>
            {prev}
            {", "}
            {curr}
          </>
        ))
      : null;

  /* ---- Author formatting ---- */
  const authorList = paper.author
    ? paper.author
        .split(/\s+and\s+|\n/)
        .map((a) => formatAuthorName(a.trim()))
        .filter(Boolean)
    : [];
  const authorSeparator = ", ";
  const authorCollapsed = !authorsExpanded && authorList.length > 10;
  const authorDisplay =
    authorList.length > 0 ? (
      <div className="detail-info-authors">
        <span>
          {authorCollapsed
            ? authorList.slice(0, 10).join(authorSeparator) + authorSeparator
            : authorList.join(authorSeparator)}
        </span>
        {authorList.length > 10 && (
          <button
            className="btn-link"
            onClick={() => setAuthorsExpanded((v) => !v)}
            style={{
              fontSize: "12px",
              padding: 0,
              border: "none",
              background: "none",
              color: "var(--accent)",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {authorsExpanded
              ? "Show less"
              : `and ${authorList.length - 10} more`}
          </button>
        )}
      </div>
    ) : null;

  return (
    <div className="detail-info">
      <div className="detail-info-header">
        {citationLine && (
          <div className="detail-citation-line">{citationLine}</div>
        )}
        <TranslatableTitle
          title={paper.title || "(no title)"}
          translatedTitle={transResult?.title}
          translating={transLoading}
          onTranslate={handleTranslate}
        />
        {authorDisplay}
      </div>

      <div className="detail-section">
        <div className="detail-section-title">
          <span style={{ fontSize: "12px", fontWeight: 700 }}>Abstract</span>
        </div>
        <div className="detail-section-title-row">
          <div className="abstract-lang-tabs">
            <button
              className={`abstract-lang-tab${abstractLang === "en" ? " active" : ""}`}
              onClick={() => setAbstractLang("en")}
            >
              English
            </button>
            <button
              className={`abstract-lang-tab${abstractLang === "zh" ? " active" : ""}`}
              onClick={() => setAbstractLang("zh")}
            >
              Chinese
            </button>
          </div>
          {abstractLang === "zh" && !transResult && (
            <span className="ai-panel-muted">
              Click Translate above to generate a Chinese translation.
            </span>
          )}
        </div>

        {abstractLang === "en" && paper.abstract && (
          <div className="detail-abstract">{paper.abstract}</div>
        )}
        {abstractLang === "en" && !paper.abstract && (
          <p className="detail-empty-hint">No abstract available.</p>
        )}

        {abstractLang === "zh" && transResult && (
          <div
            className="detail-abstract"
            dangerouslySetInnerHTML={md(transResult.abstract)}
          />
        )}
        {abstractLang === "zh" && !transResult && !transLoading && (
          <p className="detail-empty-hint">
            Click &ldquo;Translate&rdquo; to generate a Chinese translation.
          </p>
        )}

        {transError && <div className="ai-panel-error">{transError}</div>}

        {transResult && abstractLang === "zh" && (
          <button
            className="btn btn-small"
            onClick={handleTranslate}
            disabled={transLoading}
            style={{ marginTop: "8px" }}
          >
            {transLoading ? "Translating..." : "Re-translate"}
          </button>
        )}
      </div>
    </div>
  );
}
