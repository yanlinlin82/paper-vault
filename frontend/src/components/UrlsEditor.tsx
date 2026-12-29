interface UrlsEditorProps {
  urls: string[];
  onChange: (urls: string[]) => void;
  disabled?: boolean;
}

/** Editable list of URLs associated with one paper. */
export default function UrlsEditor({
  urls,
  onChange,
  disabled = false,
}: UrlsEditorProps) {
  const update = (index: number, value: string) => {
    onChange(urls.map((url, i) => (i === index ? value : url)));
  };

  const remove = (index: number) => {
    onChange(urls.filter((_, i) => i !== index));
  };

  return (
    <div className="url-editor">
      <div className="url-editor-rows">
        {urls.map((url, i) => (
          <div className="url-editor-row" key={i}>
            <input
              className="dialog-input"
              type="text"
              placeholder="https://..."
              value={url}
              onChange={(e) => update(i, e.target.value)}
              disabled={disabled}
            />
            <button
              type="button"
              className="btn btn-small btn-danger"
              title="Remove URL"
              disabled={disabled}
              onClick={() => remove(i)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <div className="url-editor-toolbar">
        <button
          type="button"
          className="btn btn-small"
          disabled={disabled}
          onClick={() => onChange([...urls, ""])}
        >
          + Add URL
        </button>
      </div>
    </div>
  );
}
