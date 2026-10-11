import { describe, it, expect } from "vitest";
import { createLoadGuard } from "../loadGuard";

describe("createLoadGuard", () => {
  it("issues strictly increasing tokens", () => {
    const guard = createLoadGuard();
    const first = guard.next();
    const second = guard.next();
    const third = guard.next();
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
  });

  it("supersedes the earlier token when a later one is issued", () => {
    const guard = createLoadGuard();
    const earlier = guard.next();
    const later = guard.next();
    expect(guard.isCurrent(earlier)).toBe(false);
    expect(guard.isCurrent(later)).toBe(true);
  });

  it("keeps only the latest token current", () => {
    const guard = createLoadGuard();
    const tokens = [guard.next(), guard.next(), guard.next(), guard.next()];
    const current = tokens.filter((token) => guard.isCurrent(token));
    expect(current).toEqual([tokens[tokens.length - 1]]);
  });

  it("invalidates every pending token", () => {
    const guard = createLoadGuard();
    const first = guard.next();
    const second = guard.next();
    guard.invalidate();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(false);
  });

  it("accepts a token issued after invalidate", () => {
    const guard = createLoadGuard();
    guard.next();
    guard.invalidate();
    const token = guard.next();
    expect(guard.isCurrent(token)).toBe(true);
  });

  it("rejects tokens that were never issued", () => {
    const guard = createLoadGuard();
    guard.next();
    expect(guard.isCurrent(0)).toBe(false);
    expect(guard.isCurrent(999)).toBe(false);
  });
});
