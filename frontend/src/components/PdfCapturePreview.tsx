import { useEffect } from "react";

interface Props {
  dataUrl: string;
  onCopy: () => void;
  onSave: () => void;
  onClose: () => void;
}

/**
 * Preview for a region captured inside the PDF viewer, with clipboard and
 * file actions.
 */
export default function PdfCapturePreview({
  dataUrl,
  onCopy,
  onSave,
  onClose,
}: Props) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="pdf-capture-modal" onClick={onClose}>
      <div className="pdf-capture-card" onClick={(event) => event.stopPropagation()}>
        <img
          className="pdf-capture-image"
          src={dataUrl}
          alt="Captured page region"
        />
        <div className="pdf-capture-actions">
          <button className="btn btn-small" onClick={onClose}>
            Close
          </button>
          <div className="pdf-capture-actions-right">
            <button className="btn btn-small" onClick={onCopy}>
              Copy
            </button>
            <button className="btn btn-primary btn-small" onClick={onSave}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
