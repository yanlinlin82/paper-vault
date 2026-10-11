/**
 * Monotonic request guard for racing async loads.
 *
 * Each call to `next()` returns a token larger than every token issued
 * before it. A caller keeps its token and checks `isCurrent(token)` after
 * the request settles: only the token from the most recent request is
 * still current, so a slow stale response cannot overwrite the state
 * produced by a newer one. `invalidate()` makes every outstanding token
 * stale at once (e.g. when the owning component unmounts).
 */
export interface LoadGuard {
  /** Issue a new token, superseding all previously issued tokens. */
  next(): number;
  /** True when `token` is the most recently issued, non-invalidated token. */
  isCurrent(token: number): boolean;
  /** Invalidate every outstanding token. */
  invalidate(): void;
}

export function createLoadGuard(): LoadGuard {
  let current = 0;

  return {
    next: () => ++current,
    isCurrent: (token) => token === current,
    invalidate: () => {
      current += 1;
    },
  };
}
