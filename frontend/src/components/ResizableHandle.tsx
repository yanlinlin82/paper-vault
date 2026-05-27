import { useRef, useEffect, useCallback } from "react";

interface Props {
  onResize: (delta: number) => void;
}

export default function ResizableHandle({ onResize }: Props) {
  const dragging = useRef(false);
  const startX = useRef(0);
  const accumulated = useRef(0);
  const rafId = useRef<number | null>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const flushAccumulated = useCallback(() => {
    if (accumulated.current !== 0) {
      onResizeRef.current(accumulated.current);
      accumulated.current = 0;
    }
    rafId.current = null;
  }, []);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    startX.current = e.clientX;
    accumulated.current = 0;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      const delta = e.clientX - startX.current;
      startX.current = e.clientX;
      accumulated.current += delta;

      if (rafId.current === null) {
        rafId.current = requestAnimationFrame(flushAccumulated);
      }
    };

    const handleMouseUp = () => {
      if (dragging.current) {
        dragging.current = false;
        // Flush any remaining delta
        if (rafId.current !== null) {
          cancelAnimationFrame(rafId.current);
          rafId.current = null;
        }
        if (accumulated.current !== 0) {
          onResizeRef.current(accumulated.current);
          accumulated.current = 0;
        }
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
    };
  }, [flushAccumulated]);

  return <div className="resize-handle" onMouseDown={handleMouseDown} />;
}
