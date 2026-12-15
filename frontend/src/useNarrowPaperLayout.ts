import { useEffect, useState } from "react";

/** Media query matching viewports too narrow for a docked PDF + sidebar. */
export const NARROW_PAPER_LAYOUT_QUERY = "(max-width: 899px)";

function readNarrowViewport(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(NARROW_PAPER_LAYOUT_QUERY).matches;
}

/**
 * Track whether the viewport is narrow enough that the paper sidebar should
 * become an overlay drawer instead of sharing width with the document viewer.
 *
 * Falls back to `false` when `window.matchMedia` is unavailable (e.g. jsdom).
 */
export function useNarrowPaperLayout(): boolean {
  const [isNarrow, setIsNarrow] = useState(readNarrowViewport);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const mediaQuery = window.matchMedia(NARROW_PAPER_LAYOUT_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsNarrow(event.matches);
    };

    setIsNarrow(mediaQuery.matches);

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }

    // Legacy Safari/WebKit fallback.
    if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
  }, []);

  return isNarrow;
}
