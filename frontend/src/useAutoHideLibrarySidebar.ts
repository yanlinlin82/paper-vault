import { useEffect, useState } from "react";
import { shouldAutoHideLibrarySidebar } from "./paperListLayout";

function readViewportWidth(): number {
  if (typeof window === "undefined" || typeof window.innerWidth !== "number") {
    return 0;
  }
  return window.innerWidth;
}

/**
 * Track whether the library sidebar has to step aside because the window is
 * too narrow to keep it docked beside a clearly readable paper table.
 *
 * Returns `false` when the viewport width is unknown (e.g. on the server).
 */
export function useAutoHideLibrarySidebar(sidebarWidth: number): boolean {
  const [viewportWidth, setViewportWidth] = useState(readViewportWidth);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setViewportWidth(readViewportWidth());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return shouldAutoHideLibrarySidebar(viewportWidth, sidebarWidth);
}
