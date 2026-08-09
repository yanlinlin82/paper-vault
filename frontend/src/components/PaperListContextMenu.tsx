import { useState } from "react";
import type { Paper } from "../types";

interface Props {
  x: number;
  y: number;
  paperKeys: string[];
  papers: Paper[];
  onStar: (color: string | null) => void;
  onDownload: () => void;
  onOpenDoi: () => void;
  onOpenPdf: () => void;
  onShowInFolder: () => void;
  onAttachFiles: () => void;
  onCopyId: (value: string) => void;
  onOpen?: () => void;
  onPreview?: () => void;
}

export default function PaperListContextMenu({
  x,
  y,
  paperKeys,
  papers,
  onStar,
  onDownload,
  onOpenDoi,
  onOpenPdf,
  onShowInFolder,
  onAttachFiles,
  onCopyId,
  onOpen,
  onPreview,
}: Props) {
  const isSingle = paperKeys.length === 1;
  const targetPapers = papers.filter((p) => paperKeys.includes(p.key));
  const hasPdf = targetPapers.some((p) =>
    p.files.some((f) => f.name.toLowerCase().endsWith(".pdf")),
  );
  const hasDoi = targetPapers.some((p) => p.doi);
  const allStarred = targetPapers.every((p) => p.star);
  const anyStarred = targetPapers.some((p) => p.star);

  // Paper identifiers for the "Copy paper ID" submenu (single paper only).
  const singlePaper = isSingle
    ? papers.find((p) => paperKeys.includes(p.key))
    : undefined;
  const doi = singlePaper?.doi?.trim() || undefined;
  const pmid = singlePaper?.pmid?.trim() || undefined;
  const pmcRaw = singlePaper?.pmc?.trim();
  const pmcid = pmcRaw
    ? pmcRaw.toUpperCase().startsWith("PMC")
      ? pmcRaw
      : `PMC${pmcRaw}`
    : undefined;
  const arxivId =
    singlePaper?.eprint?.trim() &&
    singlePaper.archiveprefix?.trim().toLowerCase() === "arxiv"
      ? singlePaper.eprint.trim()
      : undefined;
  const hasAnyId = !!(doi || pmid || pmcid || arxivId);

  // Adjust position to avoid going off-screen
  const menuX = Math.min(x, window.innerWidth - 220);
  const menuY = Math.min(y, window.innerHeight - 300);

  const [subOpen, setSubOpen] = useState(false);
  // Open the submenu to the left when the menu sits near the right edge.
  const subOpenLeft = menuX > window.innerWidth - 400;
  const subStyle = subOpenLeft
    ? { left: "auto" as const, right: "100%" as const }
    : undefined;

  return (
    <div
      className="context-menu"
      style={{ left: menuX, top: menuY }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Open in tab — only for single paper */}
      {isSingle && (
        <div className="context-menu-item" onClick={onOpen}>
          <span className="context-menu-icon">{"\u2197"}</span>
          Open
        </div>
      )}

      {/* Preview in panel — only for single paper */}
      {isSingle && (
        <div className="context-menu-item" onClick={onPreview}>
          <span className="context-menu-icon">{"\u25B6"}</span>
          Preview
        </div>
      )}

      {/* Divider after Open/Preview */}
      {isSingle && <div className="context-menu-divider" />}

      {/* Star / Unstar */}
      {allStarred ? (
        <div
          className="context-menu-item context-menu-item-active"
          onClick={() => onStar(null)}
        >
          <span className="context-menu-icon">{"\u2605"}</span>
          Unstar
          <span className="context-menu-hint">
            {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
          </span>
        </div>
      ) : (
        <div className="context-menu-item" onClick={() => onStar("yellow")}>
          <span className="context-menu-icon">{"\u2606"}</span>
          Star
          <span className="context-menu-hint">
            {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
          </span>
        </div>
      )}
      {/* If mixed, show the opposite action as a second option */}
      {!allStarred &&
        !targetPapers.every((p) => !p.star) &&
        targetPapers.some((p) => p.star) && (
          <div className="context-menu-item" onClick={() => onStar(null)}>
            <span className="context-menu-icon">{"\u2605"}</span>
            Unstar
            <span className="context-menu-hint">
              {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
            </span>
          </div>
        )}

      <div className="context-menu-divider" />

      {/* Fetch full text — always shown */}
      <div className="context-menu-item" onClick={onDownload}>
        <span className="context-menu-icon">{"\u2913"}</span>
        Fetch full text
        <span className="context-menu-hint">
          {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
        </span>
      </div>

      {/* Single-paper-only items */}
      {isSingle && <div className="context-menu-divider" />}

      {isSingle && (
        <>
          {/* Open DOI webpage */}
          <div
            className={`context-menu-item ${!hasDoi ? "context-menu-item-disabled" : ""}`}
            onClick={hasDoi ? onOpenDoi : undefined}
          >
            <span className="context-menu-icon">{"\u2199"}</span>
            Open DOI webpage
          </div>

          {/* Open PDF */}
          <div
            className={`context-menu-item ${!hasPdf ? "context-menu-item-disabled" : ""}`}
            onClick={hasPdf ? onOpenPdf : undefined}
          >
            <span className="context-menu-icon">{"\uD83D\uDCC4"}</span>
            Open with default app
          </div>

          {/* Show in folder */}
          <div
            className={`context-menu-item ${!hasPdf ? "context-menu-item-disabled" : ""}`}
            onClick={hasPdf ? onShowInFolder : undefined}
          >
            <span className="context-menu-icon">{"\uD83D\uDCC1"}</span>
            Show in folder
          </div>

          <div className="context-menu-divider" />

          {/* Attach file(s) */}
          <div className="context-menu-item" onClick={onAttachFiles}>
            <span className="context-menu-icon">{"\uD83D\uDCCE"}</span>
            Attach file(s)
          </div>

          <div className="context-menu-divider" />

          {/* Copy paper ID submenu — items enable/disable by identifier */}
          <div
            className="context-menu-submenu-wrap"
            onMouseEnter={() => hasAnyId && setSubOpen(true)}
            onMouseLeave={() => setSubOpen(false)}
          >
            <div
              className={`context-menu-item ${!hasAnyId ? "context-menu-item-disabled" : ""}`}
            >
              <span className="context-menu-icon">{"\uD83D\uDCCB"}</span>
              Copy paper ID
              <span className="context-menu-sub-arrow">{"\u25B8"}</span>
            </div>
            {subOpen && hasAnyId && (
              <div className="context-menu-sub" style={subStyle}>
                <div
                  className={`context-menu-item ${!doi ? "context-menu-item-disabled" : ""}`}
                  onClick={doi ? () => onCopyId(doi) : undefined}
                >
                  <span className="context-menu-icon">{"\uD83D\uDCCB"}</span>
                  DOI
                  {doi && <span className="context-menu-hint">{doi}</span>}
                </div>
                <div
                  className={`context-menu-item ${!pmid ? "context-menu-item-disabled" : ""}`}
                  onClick={pmid ? () => onCopyId(pmid) : undefined}
                >
                  <span className="context-menu-icon">{"\uD83D\uDCCB"}</span>
                  PMID
                  {pmid && <span className="context-menu-hint">{pmid}</span>}
                </div>
                <div
                  className={`context-menu-item ${!pmcid ? "context-menu-item-disabled" : ""}`}
                  onClick={pmcid ? () => onCopyId(pmcid) : undefined}
                >
                  <span className="context-menu-icon">{"\uD83D\uDCCB"}</span>
                  PMCID
                  {pmcid && <span className="context-menu-hint">{pmcid}</span>}
                </div>
                <div
                  className={`context-menu-item ${!arxivId ? "context-menu-item-disabled" : ""}`}
                  onClick={arxivId ? () => onCopyId(arxivId) : undefined}
                >
                  <span className="context-menu-icon">{"\uD83D\uDCCB"}</span>
                  arXiv ID
                  {arxivId && <span className="context-menu-hint">{arxivId}</span>}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
