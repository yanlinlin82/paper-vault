import { useCallback, useEffect, useRef, useState } from "react";
import { fetchReindexProgress } from "./api";
import type { ReindexProgress } from "./api";

type StopPolling = () => void;

/**
 * On-demand polling of the search-index rebuild progress.
 *
 * ``onReady`` runs once the index reports ready (the caller refreshes its
 * data). Polling stops on idle unless ``keepOnIdle`` is set, which covers the
 * window between starting a rebuild and its first "building" response.
 */
export function useReindexPolling(onReady: () => void) {
  const [progress, setProgress] = useState<ReindexProgress | null>(null);
  const stopRef = useRef<StopPolling | null>(null);
  const onReadyRef = useRef(onReady);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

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
          const next = await fetchReindexProgress();
          if (!mounted) return;
          if (next.status !== "idle") setProgress(next);
          if (next.status === "building") {
            pollTimer = setTimeout(poll, 1000);
          } else if (next.status === "ready") {
            // Index is ready: let the caller refresh library data.
            onReadyRef.current();
          } else if (next.status === "error") {
            // Keep the dialog open so the error stays visible.
          } else if (keepOnIdle) {
            // Idle but a rebuild was just initiated — keep polling.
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
