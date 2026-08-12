import { useRef, useEffect, useCallback } from "react";

interface Props {
  onResize: (delta: number) => void;
  onDblClick?: () => void;
  orientation?: "vertical" | "horizontal";
}

export default function ResizableHandle({
  onResize,
  onDblClick,
  orientation = "vertical",
}: Props) {
  const dragging = useRef(false);
  const startPos = useRef(0);
  const accumulated = useRef(0);
  const rafId = useRef<number | null>(null);
  const iframeStyles = useRef<Map<HTMLElement, string>>(new Map());
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  // Mouse events over an <iframe> (e.g. the PDF viewer) are delivered to the
  // iframe's own document, so the document-level move/up listeners would stop
  // firing mid-drag. Disable pointer events on iframes while dragging so the
  // drag keeps following the pointer and mouseup is always received.
  const disableIframes = useCallback(() => {
    iframeStyles.current.clear();
    document.querySelectorAll("iframe").forEach((el) => {
      const target = el as HTMLElement;
      iframeStyles.current.set(target, target.style.pointerEvents);
      target.style.pointerEvents = "none";
    });
  }, []);

  const restoreIframes = useCallback(() => {
    iframeStyles.current.forEach((prev, el) => {
      el.style.pointerEvents = prev;
    });
    iframeStyles.current.clear();
  }, []);

  const flushAccumulated = useCallback(() => {
    if (accumulated.current !== 0) {
      onResizeRef.current(accumulated.current);
      accumulated.current = 0;
    }
    rafId.current = null;
  }, []);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragging.current = true;
      startPos.current = orientation === "vertical" ? e.clientX : e.clientY;
      accumulated.current = 0;
      disableIframes();
      document.body.style.cursor =
        orientation === "vertical" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    },
    [orientation, disableIframes],
  );

  const handleDblClick = useCallback(() => {
    onDblClick?.();
  }, [onDblClick]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      const currentPos = orientation === "vertical" ? e.clientX : e.clientY;
      const delta = currentPos - startPos.current;
      startPos.current = currentPos;
      accumulated.current += delta;

      if (rafId.current === null) {
        rafId.current = requestAnimationFrame(flushAccumulated);
      }
    };

    const handleMouseUp = () => {
      if (dragging.current) {
        dragging.current = false;
        if (rafId.current !== null) {
          cancelAnimationFrame(rafId.current);
          rafId.current = null;
        }
        if (accumulated.current !== 0) {
          onResizeRef.current(accumulated.current);
          accumulated.current = 0;
        }
        restoreIframes();
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current);
      }
      // Unmount mid-drag: restore iframe pointer events.
      restoreIframes();
    };
  }, [flushAccumulated, orientation, restoreIframes]);

  return (
    <div
      className={`resize-handle resize-handle--${orientation === "vertical" ? "v" : "h"}`}
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDblClick}
    />
  );
}
