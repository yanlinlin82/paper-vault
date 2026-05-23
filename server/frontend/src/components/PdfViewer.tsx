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
  const [zoom, setZoom] = useState(1.0);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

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
    setZoom(1.0);
    setRotation(0);
    setLoading(true);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [url]);

  // Track container width for fit-to-width
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => setContainerWidth(el.clientWidth);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const zoomIn = () => setZoom((z) => Math.min(z + 0.25, 4.0));
  const zoomOut = () => setZoom((z) => Math.max(z - 0.25, 0.25));
  const zoomFit = () => setZoom(1.0);

  const rotateLeft = () => setRotation((r) => (r - 90) % 360);
  const rotateRight = () => setRotation((r) => (r + 90) % 360);

  // Build page array once loading is done
  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  // Calculate page width: fit-to-width (zoom=1.0) or zoomed
  const pageWidth =
    containerWidth > 0 ? Math.round(containerWidth * zoom) : undefined;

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
          <span className="pdf-zoom-label">
            {containerWidth > 0 ? `${Math.round(zoom * 100)}%` : "..."}
          </span>
          <button className="btn btn-small" onClick={zoomIn} title="Zoom in">
            +
          </button>
          <button
            className="btn btn-small"
            onClick={zoomFit}
            title="Fit to width"
          >
            Fit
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
        <div className="pdf-canvas-inner" ref={containerRef}>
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
                  width={pageWidth}
                  renderTextLayer={true}
                  renderAnnotationLayer={false}
                />
              </div>
            ))}
          </Document>
        </div>
      </div>
    </div>
  );
}
