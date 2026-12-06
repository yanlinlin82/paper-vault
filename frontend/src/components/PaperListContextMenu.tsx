import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Paper } from "../types";
import {
  normalizeArxivId,
  normalizePmcid,
  paperLinks,
} from "../paperLinks";

interface Props {
  x: number;
  y: number;
  paperKeys: string[];
  papers: Paper[];
  onStar: (color: string | null) => void;
  onDownload: () => void;
  onTranslate?: () => void;
  onMoveToTrash?: () => void;
  onDeleteForever?: () => void;
  onOpenUrl: (url: string) => void;
  onOpenPdf: () => void;
  onShowInFolder: () => void;
  onAttachFiles: () => void;
  onCopyId: (value: string) => void;
  onOpenSciHub: (url: string) => void;
  onOpen?: () => void;
  onPreview?: () => void;
}

// Common Sci-Hub mirrors. Availability changes over time, so the user picks
// the one that responds; the paper DOI is appended as the URL path.
const SCI_HUB_MIRRORS = [
  "sci-hub.se",
  "sci-hub.st",
  "sci-hub.ru",
  "sci-hub.ee",
  "sci-hub.wf",
];

interface SubmenuProps {
  icon: string;
  label: string;
  enabled: boolean;
  open: boolean;
  onHoverChange: (open: boolean) => void;
  subStyle?: CSSProperties;
  children: ReactNode;
}

/** Hover submenu used inside the paper context menu (Copy paper ID, Open Sci-Hub). */
function ContextSubmenu({
  icon,
  label,
  enabled,
  open,
  onHoverChange,
  subStyle,
  children,
}: SubmenuProps) {
  return (
    <div
      className="context-menu-submenu-wrap"
      onMouseEnter={() => enabled && onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
    >
      <div
        className={`context-menu-item ${!enabled ? "context-menu-item-disabled" : ""}`}
      >
        <span className="context-menu-icon">{icon}</span>
        {label}
        <span className="context-menu-sub-arrow">{"\u25B8"}</span>
      </div>
      {open && enabled && (
        <div className="context-menu-sub" style={subStyle}>
          {children}
        </div>
      )}
    </div>
  );
}

export default function PaperListContextMenu({
  x,
  y,
  paperKeys,
  papers,
  onStar,
  onDownload,
  onTranslate,
  onMoveToTrash,
  onDeleteForever,
  onOpenUrl,
  onOpenPdf,
  onShowInFolder,
  onAttachFiles,
  onCopyId,
  onOpenSciHub,
  onOpen,
  onPreview,
}: Props) {
  const isSingle = paperKeys.length === 1;
  const targetPapers = papers.filter((p) => paperKeys.includes(p.key));
  const hasPdf = targetPapers.some((p) =>
    p.files.some((f) => f.name.toLowerCase().endsWith(".pdf")),
  );
  const allStarred = targetPapers.every((p) => p.star);

  // Paper identifiers for the "Copy paper ID" submenu (single paper only).
  const singlePaper = isSingle
    ? papers.find((p) => paperKeys.includes(p.key))
    : undefined;
  const doi = singlePaper?.doi?.trim() || undefined;
  const pmid = singlePaper?.pmid?.trim() || undefined;
  const pmcid = normalizePmcid(singlePaper?.pmc);
  const arxivId = normalizeArxivId(
    singlePaper?.eprint,
    singlePaper?.archiveprefix,
  );
  const hasAnyId = !!(doi || pmid || pmcid || arxivId);
  // Only the pages this paper can actually reach; a missing identifier hides
  // its item instead of greying it out (Copy paper ID already reports gaps).
  const onlineLinks = isSingle && singlePaper ? paperLinks(singlePaper) : [];

  // Adjust position to avoid going off-screen
  const menuX = Math.min(x, window.innerWidth - 220);
  const menuY = Math.min(y, window.innerHeight - 300);

  const [subOpen, setSubOpen] = useState(false);
  const [sciHubOpen, setSciHubOpen] = useState(false);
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

      {/* Translate titles — always shown when a handler is provided */}
      {onTranslate && (
        <div className="context-menu-item" onClick={onTranslate}>
          <span className="context-menu-icon">{"\u6587"}</span>
          Translate
          <span className="context-menu-hint">
            {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
          </span>
        </div>
      )}

      {/* Single-paper-only items */}
      {isSingle && <div className="context-menu-divider" />}

      {isSingle && (
        <>
          {/* Outbound pages: DOI, PubMed, PMC, arXiv — rendered when present */}
          {onlineLinks.map((link) => (
            <div
              key={link.label}
              className="context-menu-item"
              onClick={() => onOpenUrl(link.url)}
            >
              <span className="context-menu-icon">{"\u2199"}</span>
              {link.label}
            </div>
          ))}

          {/* Open Sci-Hub submenu — mirrors receive the paper DOI in the URL */}
          <ContextSubmenu
            icon={"\u2192"}
            label="Open Sci-Hub"
            enabled={!!doi}
            open={sciHubOpen}
            onHoverChange={(open) => {
              setSciHubOpen(open);
              if (open) setSubOpen(false);
            }}
            subStyle={subStyle}
          >
            {SCI_HUB_MIRRORS.map((mirror) => (
              <div
                key={mirror}
                className="context-menu-item"
                onClick={() => onOpenSciHub(`https://${mirror}/${encodeURI(doi!)}`)}
              >
                <span className="context-menu-icon">{"\u25C9"}</span>
                {mirror}
              </div>
            ))}
          </ContextSubmenu>

          {/* Open PDF */}
          <div
            className={`context-menu-item ${!hasPdf ? "context-menu-item-disabled" : ""}`}
            onClick={hasPdf ? onOpenPdf : undefined}
          >
            <span className="context-menu-icon">{"\u25A4"}</span>
            Open with default app
          </div>

          {/* Show in folder */}
          <div
            className={`context-menu-item ${!hasPdf ? "context-menu-item-disabled" : ""}`}
            onClick={hasPdf ? onShowInFolder : undefined}
          >
            <span className="context-menu-icon">{"\u25A3"}</span>
            Show in folder
          </div>

          <div className="context-menu-divider" />

          {/* Attach file(s) */}
          <div className="context-menu-item" onClick={onAttachFiles}>
            <span className="context-menu-icon">{"\u271A"}</span>
            Attach file(s)
          </div>

          <div className="context-menu-divider" />

          {/* Copy paper ID submenu — items enable/disable by identifier */}
          <ContextSubmenu
            icon={"\u29C9"}
            label="Copy paper ID"
            enabled={hasAnyId}
            open={subOpen}
            onHoverChange={(open) => {
              setSubOpen(open);
              if (open) setSciHubOpen(false);
            }}
            subStyle={subStyle}
          >
            <div
              className={`context-menu-item ${!doi ? "context-menu-item-disabled" : ""}`}
              onClick={doi ? () => onCopyId(doi) : undefined}
            >
              <span className="context-menu-icon">{"\u29C9"}</span>
              DOI
              {doi && <span className="context-menu-hint">{doi}</span>}
            </div>
            <div
              className={`context-menu-item ${!pmid ? "context-menu-item-disabled" : ""}`}
              onClick={pmid ? () => onCopyId(pmid) : undefined}
            >
              <span className="context-menu-icon">{"\u29C9"}</span>
              PMID
              {pmid && <span className="context-menu-hint">{pmid}</span>}
            </div>
            <div
              className={`context-menu-item ${!pmcid ? "context-menu-item-disabled" : ""}`}
              onClick={pmcid ? () => onCopyId(pmcid) : undefined}
            >
              <span className="context-menu-icon">{"\u29C9"}</span>
              PMCID
              {pmcid && <span className="context-menu-hint">{pmcid}</span>}
            </div>
            <div
              className={`context-menu-item ${!arxivId ? "context-menu-item-disabled" : ""}`}
              onClick={arxivId ? () => onCopyId(arxivId) : undefined}
            >
              <span className="context-menu-icon">{"\u29C9"}</span>
              arXiv ID
              {arxivId && <span className="context-menu-hint">{arxivId}</span>}
            </div>
          </ContextSubmenu>
        </>
      )}

      {/* Delete / move to trash — shown when a handler is provided */}
      {(onMoveToTrash || onDeleteForever) && (
        <div className="context-menu-divider" />
      )}
      {onMoveToTrash && (
        <div
          className="context-menu-item context-menu-item--danger"
          onClick={onMoveToTrash}
        >
          <span className="context-menu-icon">{"\u2716"}</span>
          Move to Trash
          <span className="context-menu-hint">
            {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
          </span>
        </div>
      )}
      {onDeleteForever && (
        <div
          className="context-menu-item context-menu-item--danger"
          onClick={onDeleteForever}
        >
          <span className="context-menu-icon">{"\u2716"}</span>
          Delete Permanently
          <span className="context-menu-hint">
            {paperKeys.length > 1 ? ` (${paperKeys.length})` : ""}
          </span>
        </div>
      )}
    </div>
  );
}
