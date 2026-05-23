import { useState, useRef, useCallback, useEffect } from "react";
import { Document, Page, pdfjs } from "react-pdf";

// Load pdf.js built-in CSS for text layer / annotation layer
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";

// Load pdf.js worker from CDN
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

interface Props {
  url: string;
  filename: string;
}

export default function PdfViewer({ url, filename }: Props) {
  const [numPages, setNumPages] = useState<number>(0);
  const [scale, setScale] = useState(1.0);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  const onLoadSuccess = useCallback(
    ({ numPages: total }: { numPages: number }) => {
      setNumPages(total);
      setLoading(false);
    },
    [],
  );

  const onLoadError = useCallback(() => {
    setLoading(false);
  }, []);

  // Reset when URL changes
  useEffect(() => {
    setScale(1.0);
    setRotation(0);
    setLoading(true);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [url]);

  const zoomIn = () => setScale((s) => Math.min(s + 0.25, 3.0));
  const zoomOut = () => setScale((s) => Math.max(s - 0.25, 0.5));
  const zoomReset = () => setScale(1.0);

  const rotateLeft = () => setRotation((r) => (r - 90) % 360);
  const rotateRight = () => setRotation((r) => (r + 90) % 360);

  // Build page array once loading is done
  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div className="pdf-viewer">
      {/* Toolbar */}
      <div className="pdf-toolbar">
        <span className="pdf-filename" title={filename}>
          {filename}
        </span>
        <div className="pdf-pages-info">
          {loading ? "..." : `${numPages} page${numPages !== 1 ? "s" : ""}`}
        </div>
        <div className="pdf-zoom">
          <button className="btn btn-small" onClick={zoomOut} title="Zoom out">
            −
          </button>
          <span className="pdf-zoom-label">{Math.round(scale * 100)}%</span>
          <button className="btn btn-small" onClick={zoomIn} title="Zoom in">
            +
          </button>
          <button
            className="btn btn-small"
            onClick={zoomReset}
            title="Reset zoom"
          >
            1:1
          </button>
        </div>
        <div className="pdf-rotate">
          <button
            className="btn btn-small"
            onClick={rotateLeft}
            title="Rotate left"
          >
            ↺
          </button>
          <button
            className="btn btn-small"
            onClick={rotateRight}
            title="Rotate right"
          >
            ↻
          </button>
          {rotation !== 0 && (
            <button
              className="btn btn-small"
              onClick={() => setRotation(0)}
              title="Reset rotation"
            >
              0°
            </button>
          )}
        </div>
      </div>

      {/* Scrollable canvas area */}
      <div className="pdf-canvas-area" ref={scrollRef}>
        <Document
          file={url}
          onLoadSuccess={onLoadSuccess}
          onLoadError={onLoadError}
          loading={<div className="pdf-loading">Loading PDF...</div>}
          error={<div className="pdf-error">Failed to load PDF.</div>}
        >
          {pageNumbers.map((pageNum) => (
            <div
              key={pageNum}
              className="pdf-page-wrapper"
              style={{ transform: `rotate(${rotation}deg)` }}
            >
              <Page
                pageNumber={pageNum}
                scale={scale}
                renderTextLayer={true}
                renderAnnotationLayer={false}
              />
            </div>
          ))}
        </Document>
      </div>
    </div>
  );
}
