import { useEffect, useRef } from "react";
import { completeUiCommand, pollUiCommand, reportUiState } from "./api";
import type { UiCommand, UiSnapshot } from "./types";

export interface UiCommandChannelOptions {
  snapshot: UiSnapshot;
  dispatch: (command: UiCommand) => Promise<unknown>;
  enabled?: boolean;
}

/**
 * Bridge between the React renderer and the backend UI command queue.
 *
 * - Reports the snapshot (debounced, plus a 10 s heartbeat).
 * - Long-polls for commands and acknowledges each result exactly once.
 *
 * The channel carries presentation only; business writes stay on the REST API.
 */
export function useUiCommandChannel({
  snapshot,
  dispatch,
  enabled = true,
}: UiCommandChannelOptions): void {
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const seenRef = useRef(new Set<string>());
  const snapshotJson = JSON.stringify(snapshot);

  // Debounced snapshot report on every meaningful state change.
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      void reportUiState(JSON.parse(snapshotJson) as UiSnapshot).catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [snapshotJson, enabled]);

  // Heartbeat so `renderer_connected` stays true while the app is idle.
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      void reportUiState(JSON.parse(snapshotJson) as UiSnapshot).catch(() => {});
    }, 10_000);
    return () => clearInterval(timer);
  }, [snapshotJson, enabled]);

  // Long-poll loop. One command is executed at a time.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const run = async () => {
      while (!cancelled) {
        let command: UiCommand | null = null;
        try {
          command = await pollUiCommand(20);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
          continue;
        }
        if (cancelled) return;
        if (!command) continue;

        if (seenRef.current.has(command.id)) {
          // A duplicate delivery (lease retry): acknowledge without re-running.
          await completeUiCommand(command.id, { ok: true, result: {} }).catch(
            () => {},
          );
          continue;
        }
        seenRef.current.add(command.id);

        try {
          const result = await dispatchRef.current(command);
          await completeUiCommand(command.id, {
            ok: true,
            result: (result as Record<string, unknown>) ?? {},
          }).catch(() => {});
        } catch (error) {
          await completeUiCommand(command.id, {
            ok: false,
            error: { message: String(error) },
          }).catch(() => {});
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
}
