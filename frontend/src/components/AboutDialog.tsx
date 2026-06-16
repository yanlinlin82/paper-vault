interface Props {
  version: string | null;
  onClose: () => void;
}

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="abg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#475569"/>
      <stop offset="100%" stop-color="#334155"/>
    </linearGradient>
    <linearGradient id="avault" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#64748b"/>
      <stop offset="100%" stop-color="#475569"/>
    </linearGradient>
    <linearGradient id="apaper" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="100%" stop-color="#e2e8f0"/>
    </linearGradient>
    <linearGradient id="atext" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#94a3b8"/>
      <stop offset="100%" stop-color="#64748b"/>
    </linearGradient>
  </defs>
  <circle cx="256" cy="256" r="240" fill="url(#abg)"/>
  <rect x="116" y="156" width="280" height="240" rx="24" ry="24" fill="url(#avault)" stroke="#334155" stroke-width="3"/>
  <circle cx="140" cy="216" r="8" fill="#334155"/>
  <circle cx="140" cy="336" r="8" fill="#334155"/>
  <rect x="156" y="186" width="200" height="240" rx="8" ry="8" fill="url(#apaper)" stroke="#cbd5e1" stroke-width="2"/>
  <path d="M356 186 L356 206 L336 206 L336 186 Z" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1"/>
  <path d="M336 186 L356 186 L356 206" fill="none" stroke="#cbd5e1" stroke-width="1.5"/>
  <rect x="180" y="216" width="120" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="240" width="152" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="264" width="140" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="288" width="100" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="312" width="152" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="336" width="130" height="10" rx="5" fill="url(#atext)"/>
  <rect x="180" y="360" width="110" height="10" rx="5" fill="url(#atext)"/>
  <circle cx="316" cy="276" r="36" fill="#334155" stroke="#1e293b" stroke-width="3"/>
  <circle cx="316" cy="276" r="28" fill="#475569" stroke="#1e293b" stroke-width="2"/>
  <circle cx="316" cy="276" r="6" fill="#1e293b"/>
  <path d="M316 248 L316 256" stroke="#94a3b8" stroke-width="3" stroke-linecap="round"/>
  <path d="M338 262 L332 268" stroke="#94a3b8" stroke-width="3" stroke-linecap="round"/>
  <path d="M344 276 L336 276" stroke="#94a3b8" stroke-width="3" stroke-linecap="round"/>
  <path d="M338 290 L332 284" stroke="#94a3b8" stroke-width="3" stroke-linecap="round"/>
  <rect x="296" y="372" width="40" height="8" rx="4" fill="#1e293b"/>
</svg>`;

export default function AboutDialog({ version, onClose }: Props) {
  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog about-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <h2>About Paper Vault</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          <div
            className="about-icon"
            dangerouslySetInnerHTML={{ __html: ICON_SVG }}
          />
          <div className="about-name">Paper Vault</div>
          <div className="about-version">Version {version ?? "Unknown"}</div>
          <div className="about-desc">
            A file-based vault for research papers and BibTeX metadata.
          </div>
          <div className="about-links">
            <a
              href="https://github.com/yanlinlin82/paper-vault"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
            <span className="about-sep">&middot;</span>
            <a
              href="https://github.com/yanlinlin82/paper-vault/blob/main/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
            >
              MIT License
            </a>
          </div>
          <div className="about-actions">
            <button className="btn btn-primary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
