import { afterEach, describe, expect, it, vi } from "vitest";

import { LEADER_TIMEOUT_MS, createLeaderKey } from "../leaderKey";

describe("createLeaderKey", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("arms and expires after the timeout", () => {
    vi.useFakeTimers();
    const leader = createLeaderKey(1000);

    leader.arm();
    expect(leader.isArmed()).toBe(true);

    vi.advanceTimersByTime(999);
    expect(leader.isArmed()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(leader.isArmed()).toBe(false);
  });

  it("re-arming restarts the timeout", () => {
    vi.useFakeTimers();
    const leader = createLeaderKey(1000);

    leader.arm();
    vi.advanceTimersByTime(900);
    leader.arm();
    vi.advanceTimersByTime(900);

    expect(leader.isArmed()).toBe(true);
  });

  it("disarm clears an armed prefix", () => {
    const leader = createLeaderKey();

    leader.arm();
    leader.disarm();

    expect(leader.isArmed()).toBe(false);
  });

  it("dispose cancels the pending timer", () => {
    vi.useFakeTimers();
    const leader = createLeaderKey(LEADER_TIMEOUT_MS);

    leader.arm();
    leader.dispose();
    vi.advanceTimersByTime(LEADER_TIMEOUT_MS);

    expect(leader.isArmed()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
