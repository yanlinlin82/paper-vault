import { useCallback, useEffect, useRef, useState } from "react";

interface Props {
  url: string;
  filename: string;
}

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "json",
  "xml",
  "csv",
  "tsv",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "log",
  "env",
  "sh",
  "bash",
  "zsh",
  "py",
  "js",
  "ts",
  "jsx",
  "tsx",
  "css",
  "scss",
  "less",
  "html",
  "htm",
  "sql",
  "r",
  "rst",
  "tex",
  "bib",
  "nfo",
  "properties",
  "gradle",
  "makefile",
  "dockerfile",
  "gitignore",
  "svg",
]);

export function isTextFile(name: string): boolean {
  const ext = name.toLowerCase().split(".").pop();
  if (!ext) return false;
  return TEXT_EXTENSIONS.has(ext);
}

export function TextViewer({ url, filename }: Props) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (mountedRef.current) {
        setContent(text);
      }
    } catch (e: unknown) {
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : "Failed to load file");
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  if (loading) {
    return <div className="file-viewer-text-loading">Loading…</div>;
  }

  if (error) {
    return (
      <div className="file-viewer-text-error">
        <p>Failed to load file: {error}</p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-primary"
        >
          Open file directly
        </a>
      </div>
    );
  }

  return (
    <div className="file-viewer-text">
      <div className="file-viewer-text-toolbar">
        <span className="file-viewer-text-filename">{filename}</span>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-small"
        >
          Open raw
        </a>
      </div>
      <pre className="file-viewer-text-content">
        <code>{content}</code>
      </pre>
    </div>
  );
}
