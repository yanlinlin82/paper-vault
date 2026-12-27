import { useCallback, useEffect, useState } from "react";
import { fetchCitationRelations, refreshCitationRelations } from "../api";
import type { CitationNode, CitationRelations } from "../types";

interface Props {
  paperKey: string;
  /** Open a related paper that is also in the library. */
  onOpenPaper?: (key: string) => void;
}

function nodeLabel(node: CitationNode): string {
  return node.title || node.doi || node.pmid || node.id;
}

/**
 * Sidebar panel showing what the paper cites and what cites it.
 *
 * Relations come from the persisted citation graph (``citations.json``); the
 * Fetch/Refresh button queries Semantic Scholar for this paper.
 */
export default function CitationPanel({ paperKey, onOpenPaper }: Props) {
  const [data, setData] = useState<CitationRelations | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setLoading(true);
    setError("");
    fetchCitationRelations(paperKey)
      .then((relations) => {
        if (!cancelled) setData(relations);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [paperKey]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    setError("");
    refreshCitationRelations(paperKey)
      .then(setData)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setRefreshing(false));
  }, [paperKey]);

  const hasIdentifier = !!data && (!!data.pmid || !!data.doi || !!data.arxiv);

  const renderList = (title: string, nodes: CitationNode[], total: number) => (
    <div className="detail-section">
      <div className="detail-section-title">
        {title} ({total})
        {total > nodes.length ? ` · showing ${nodes.length}` : ""}
      </div>
      {nodes.length === 0 ? (
        <p className="detail-empty-hint">None.</p>
      ) : (
        <ul className="citation-list">
          {nodes.map((node) => {
            const nodeKey = node.key;
            return (
              <li key={node.id}>
                {nodeKey && onOpenPaper ? (
                  <button
                    type="button"
                    className="citation-link"
                    onClick={() => onOpenPaper(nodeKey)}
                  >
                    {nodeLabel(node)}
                  </button>
                ) : (
                  <span>{nodeLabel(node)}</span>
                )}
                {node.year ? (
                  <span className="citation-year"> ({node.year})</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <div className="detail-info">
      <div className="detail-section">
        <div
          className="detail-section-title"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span>Citation graph</span>
          <button
            type="button"
            className="btn btn-small"
            onClick={handleRefresh}
            disabled={refreshing || loading || !hasIdentifier}
          >
            {refreshing ? "Fetching…" : data?.has_data ? "Refresh" : "Fetch"}
          </button>
        </div>

        {loading && <p className="detail-empty-hint">Loading…</p>}
        {error && <div className="ai-panel-error">{error}</div>}
        {!loading && data && !hasIdentifier && (
          <p className="detail-empty-hint">
            This paper has no PMID, DOI, or arXiv ID, so no citation data can be
            fetched.
          </p>
        )}
        {!loading && data?.fetched_at && (
          <div className="ai-panel-muted">
            Updated {new Date(data.fetched_at).toLocaleString()}
          </div>
        )}
      </div>

      {data && hasIdentifier && (
        <>
          {renderList("References", data.references, data.reference_count)}
          {renderList("Cited by", data.citations, data.citation_count)}
          {data.has_data &&
            data.references.length === 0 &&
            data.citations.length === 0 && (
              <p className="detail-empty-hint">
                No references or citations found for this paper.
              </p>
            )}
        </>
      )}
    </div>
  );
}
