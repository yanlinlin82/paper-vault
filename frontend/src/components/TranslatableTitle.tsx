interface Props {
  title: string;
  translatedTitle: string | null | undefined;
  translating: boolean;
  error?: string | null;
  /** When not provided, Translate/Re-translate buttons are hidden. */
  onTranslate?: () => void;
  onRetry?: () => void;
  onDismissError?: () => void;
}

export default function TranslatableTitle({
  title,
  translatedTitle,
  translating,
  error,
  onTranslate,
  onRetry,
  onDismissError,
}: Props) {
  return (
    <div className="translatable-title">
      <div className="translatable-title-row">
        <div className="translatable-title-text">{title || "Untitled"}</div>
        {onTranslate && !translatedTitle && !translating && !error && (
          <button
            className="btn btn-small translatable-title-btn"
            onClick={onTranslate}
          >
            Translate
          </button>
        )}
        {translating && (
          <span className="ai-panel-muted translatable-title-spinner">
            <span className="spinner" /> Translating...
          </span>
        )}
      </div>

      {error && !translating && (
        <div className="translatable-title-error">
          <span className="translatable-title-error-text">{error}</span>
          <button
            className="translatable-title-btn"
            onClick={onRetry || onTranslate}
          >
            Retry
          </button>
          {onDismissError && (
            <button
              className="translatable-title-btn translatable-title-btn--dismiss"
              onClick={onDismissError}
            >
              &times;
            </button>
          )}
        </div>
      )}

      {translatedTitle && !translating && (
        <div className="translatable-title-row">
          <span className="translatable-title-translated">
            {translatedTitle}
          </span>
          {onTranslate && (
            <button
              className="btn btn-small translatable-title-btn"
              onClick={onTranslate}
              title="Re-translate"
            >
              Re-translate
            </button>
          )}
        </div>
      )}
    </div>
  );
}
