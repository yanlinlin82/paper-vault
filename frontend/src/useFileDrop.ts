import { useEffect, useRef, useState } from "react";

interface FileDropOptions {
  /** When true, a drop is ignored (e.g. the Add Paper dialog has its own zone). */
  disabled?: boolean;
}

/**
 * Window-wide drag-and-drop for importing a PDF.
 *
 * Only drags carrying actual files are handled, so tab/label drags are
 * unaffected. Returns whether a file drag is currently over the window.
 */
export function useFileDrop(
  onPdf: (file: File) => void,
  options: FileDropOptions = {},
): boolean {
  const [active, setActive] = useState(false);
  const depthRef = useRef(0);
  const onPdfRef = useRef(onPdf);
  const disabledRef = useRef(options.disabled ?? false);

  useEffect(() => {
    onPdfRef.current = onPdf;
  }, [onPdf]);

  useEffect(() => {
    disabledRef.current = options.disabled ?? false;
  }, [options.disabled]);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depthRef.current += 1;
      setActive(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depthRef.current = 0;
      setActive(false);
      if (disabledRef.current) return;
      const pdf = Array.from(e.dataTransfer?.files ?? []).find((f) =>
        f.name.toLowerCase().endsWith(".pdf"),
      );
      if (pdf) onPdfRef.current(pdf);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return active;
}
