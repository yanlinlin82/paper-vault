import type { Paper } from '../types';
import { attachmentUrl } from '../api';

interface Props {
  paper: Paper | null;
}

export default function PaperDetail({ paper }: Props) {
  if (!paper) {
    return (
      <div className="paper-detail">
        <div className="paper-detail-empty">Select a paper to view details</div>
      </div>
    );
  }

  const metaFields: [string, string | undefined][] = [
    ['Key', paper.key],
    ['Type', paper.entry_type],
    ['Journal', paper.journal],
    ['DOI', paper.doi],
    ['URL', paper.url],
    ['Volume', paper.volume],
    ['Issue', paper.number],
    ['Pages', paper.pages],
    ['Publisher', paper.publisher],
  ];

  return (
    <div className="paper-detail">
      {/* Header */}
      <div className="detail-header">
        <div className="detail-title">{paper.title || '(no title)'}</div>
        {paper.author && <div className="detail-authors">{paper.author}</div>}
        {paper.journal && <div className="detail-journal">{paper.journal}</div>}
      </div>

      {/* Abstract */}
      {paper.abstract && (
        <div className="detail-section">
          <div className="detail-section-title">Abstract</div>
          <div className="detail-abstract">{paper.abstract}</div>
        </div>
      )}

      {/* Metadata */}
      <div className="detail-section">
        <div className="detail-section-title">Details</div>
        {metaFields
          .filter(([, v]) => v)
          .map(([label, value]) => (
            <div className="detail-field" key={label}>
              <span className="field-label">{label}</span>
              <span className="field-value">
                {label === 'DOI' && value ? (
                  <a href={`https://doi.org/${value}`} target="_blank" rel="noopener noreferrer">
                    {value}
                  </a>
                ) : label === 'URL' && value ? (
                  <a href={value} target="_blank" rel="noopener noreferrer">
                    {value}
                  </a>
                ) : (
                  value
                )}
              </span>
            </div>
          ))}
      </div>

      {/* Attachments */}
      {paper.attachments.length > 0 && (
        <div className="detail-section">
          <div className="detail-section-title">
            Attachments ({paper.attachments.length})
          </div>
          <ul className="detail-attachments">
            {paper.attachments.map((a) => (
              <li key={a.name}>
                <a
                  href={attachmentUrl(paper.key, a.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {a.name}
                  <span style={{ color: '#999', fontSize: 11 }}>
                    ({formatSize(a.size)})
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* BibTeX */}
      <div className="detail-section">
        <div className="detail-section-title">BibTeX</div>
        <pre className="detail-bibtex">{paper.raw_bib}</pre>
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
