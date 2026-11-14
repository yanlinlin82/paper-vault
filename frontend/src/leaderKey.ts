/**
 * Two-key "leader" prefix state (e.g. `g i` for Inbox).
 *
 * The prefix must expire: otherwise pressing `g` and then an unrelated key
 * later would navigate unexpectedly. Kept as a small factory so the timing
 * can be unit-tested without React.
 */

export const LEADER_TIMEOUT_MS = 1500;

export interface LeaderKey {
  /** True while a prefix is waiting for its second key. */
  isArmed(): boolean;
  /** Arm the prefix and (re)start the expiry timer. */
  arm(): void;
  /** Clear the prefix (called when the second key is consumed). */
  disarm(): void;
  /** Clear the prefix and cancel the timer (e.g. on unmount). */
  dispose(): void;
}

export function createLeaderKey(timeoutMs: number = LEADER_TIMEOUT_MS): LeaderKey {
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    isArmed: () => armed,
    arm: () => {
      armed = true;
      cancelTimer();
      timer = setTimeout(() => {
        armed = false;
        timer = null;
      }, timeoutMs);
    },
    disarm: () => {
      armed = false;
      cancelTimer();
    },
    dispose: () => {
      armed = false;
      cancelTimer();
    },
  };
}
