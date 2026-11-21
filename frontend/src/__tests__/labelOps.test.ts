import { describe, expect, it } from "vitest";

import { hasFailedOp, labelsAfterOps } from "../labelOps";

describe("labelsAfterOps", () => {
  it("applies every fulfilled operation", () => {
    expect(
      labelsAfterOps(["methods"], ["review"], ["methods"], [true, true]),
    ).toEqual(["review"]);
  });

  it("keeps a label whose add failed", () => {
    expect(labelsAfterOps([], ["review"], [], [false])).toEqual([]);
  });

  it("restores a label whose remove failed", () => {
    expect(labelsAfterOps(["methods"], [], ["methods"], [false])).toEqual([
      "methods",
    ]);
  });

  it("applies the successful half of a mixed batch", () => {
    expect(
      labelsAfterOps(["methods", "draft"], ["review"], ["draft"], [false, true]),
    ).toEqual(["methods"]);
  });

  it("preserves the existing order and appends new labels", () => {
    expect(labelsAfterOps(["a", "b"], ["c"], [], [true])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("hasFailedOp", () => {
  it("detects any failure", () => {
    expect(hasFailedOp([true, true])).toBe(false);
    expect(hasFailedOp([true, false])).toBe(true);
    expect(hasFailedOp([])).toBe(false);
  });
});
