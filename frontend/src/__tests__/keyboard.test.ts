import { describe, expect, it } from "vitest";

import { isEditableTarget } from "../keyboard";

describe("isEditableTarget", () => {
  it("treats form controls as editable", () => {
    expect(isEditableTarget("INPUT", false)).toBe(true);
    expect(isEditableTarget("textarea", false)).toBe(true);
    expect(isEditableTarget("SELECT", false)).toBe(true);
  });

  it("treats contenteditable as editable", () => {
    expect(isEditableTarget("DIV", true)).toBe(true);
  });

  it("does not treat buttons or plain elements as editable", () => {
    expect(isEditableTarget("BUTTON", false)).toBe(false);
    expect(isEditableTarget("DIV", false)).toBe(false);
    expect(isEditableTarget(null, false)).toBe(false);
  });
});
