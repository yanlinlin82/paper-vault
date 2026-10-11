import { useCallback, useEffect, useRef } from "react";

export interface DebouncedSaveOptions {
  /** Whether there are unsaved changes to persist. */
  dirty: boolean;
  /** Debounce delay in milliseconds. */
  delayMs: number;
  /** Persists the current state. May return a promise for completion tracking. */
  save: () => void | Promise<void>;
  /**
   * Values identifying the current save target (e.g. paper key + filename).
   * When they change, or the hook unmounts, a pending save is flushed first
   * so edits are not lost. Must have a stable length across renders.
   */
  identity?: readonly unknown[];
}

export interface DebouncedSaveHandle {
  /** Cancel the debounce timer and run the pending save immediately. */
  flush: () => void;
}

function isThenable(value: unknown): value is Promise<void> {
  return (
    value != null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Debounce a save call and guarantee that pending edits are flushed when the
 * component unmounts or the save target (identity) changes.
 *
 * Semantics:
 * - A burst of changes while `dirty` stays true coalesces into one `save` call.
 * - `flush()` (or unmount / identity change) runs the pending save immediately.
 * - If `save` returns a promise and `dirty` is still true once it settles,
 *   a new save is scheduled (so edits made during a save are not dropped).
 *
 * The latest `save`/`delayMs`/`dirty` are kept in refs so the scheduling
 * callbacks stay stable; `save` is refreshed only inside the effect body so
 * that an identity-change flush still runs the *previous* target's save.
 */
export function useDebouncedSave({
  dirty,
  delayMs,
  save,
  identity = [],
}: DebouncedSaveOptions): DebouncedSaveHandle {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Unsaved edits exist and have not yet been handed to `save`. */
  const pendingRef = useRef(false);
  const saveRef = useRef(save);
  const delayRef = useRef(delayMs);
  const dirtyRef = useRef(dirty);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const fireRef = useRef<() => void>(() => {});

  const schedule = useCallback(() => {
    clearTimer();
    if (!pendingRef.current) {
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      fireRef.current();
    }, delayRef.current);
  }, [clearTimer]);

  const fire = useCallback(() => {
    clearTimer();
    if (!pendingRef.current) {
      return;
    }
    pendingRef.current = false;

    const result = saveRef.current();
    if (isThenable(result)) {
      const rescheduleIfStillDirty = () => {
        // Edits that arrived during the save leave `dirty` true; schedule
        // another save. Nothing to do if a timer is already pending.
        if (dirtyRef.current && timerRef.current === null) {
          pendingRef.current = true;
          schedule();
        }
      };
      Promise.resolve(result).then(
        rescheduleIfStillDirty,
        rescheduleIfStillDirty,
      );
    }
  }, [clearTimer, schedule]);

  fireRef.current = fire;

  const flush = useCallback(() => {
    fire();
  }, [fire]);

  // Debounce effect: (re)starts the timer whenever inputs change while dirty.
  // Cleanup only clears the timer (no flush) so that frequent `save` identity
  // changes during editing do not defeat the debounce.
  useEffect(() => {
    saveRef.current = save;
    delayRef.current = delayMs;
    dirtyRef.current = dirty;

    if (!dirty) {
      pendingRef.current = false;
      clearTimer();
      return;
    }

    pendingRef.current = true;
    schedule();

    return clearTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, delayMs, save, ...identity]);

  // Flush the pending save when the identity changes or on unmount. Runs its
  // cleanup (and thus the flush) before the debounce effect body refreshes
  // `saveRef`, so the previous target's save is used.
  useEffect(() => {
    return flush;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...identity]);

  return { flush };
}
