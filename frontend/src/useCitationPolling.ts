import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCitationRefreshProgress } from "./api";
import type { CitationRefreshProgress } from "./api";

type StopPolling = () => void;

/**
 * On-demand polling of the library-wide citation refresh progress.
 *
 * ``building`` polls every 1.5s; ``idle`` stops unless ``keepOnIdle`` is set
 * (the window between starting a run and its first ``building`` response).
 */
export function useCitationPolling() {
  const [progress, setProgress] = useState<CitationRefreshProgress | null>(null);
  const stopRef = useRef<StopPolling | null>(null);

  const stop = useCallback(() => {
    if (stopRef.current) {
      stopRef.current();
      stopRef.current = null;
    }
  }, []);

  const start = useCallback(
    (keepOnIdle = false) => {
      stop();
      let mounted = true;
      let pollTimer: ReturnType<typeof setTimeout>;

      const poll = async () => {
        try {
          const next = await fetchCitationRefreshProgress();
          if (!mounted) return;
          if (next.status !== "idle") setProgress(next);
          if (next.status === "building") {
            pollTimer = setTimeout(poll, 1500);
          } else if (keepOnIdle && next.status === "idle") {
            // A run was just started — give the backend thread a moment.
            pollTimer = setTimeout(poll, 1000);
          }
        } catch {
          // Network error: stop polling.
        }
      };

      poll();

      const cleanup = () => {
        mounted = false;
        clearTimeout(pollTimer);
      };
      stopRef.current = cleanup;
      return cleanup;
    },
    [stop],
  );

  useEffect(() => () => stop(), [stop]);

  return { progress, setProgress, start, stop };
}
