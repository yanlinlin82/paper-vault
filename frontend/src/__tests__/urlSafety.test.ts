import { describe, expect, it } from "vitest";

import { isExternalHttpUrl } from "../urlSafety";

describe("isExternalHttpUrl", () => {
  it("accepts http and https URLs", () => {
    expect(isExternalHttpUrl("https://example.org/paper.pdf")).toBe(true);
    expect(isExternalHttpUrl("http://example.org")).toBe(true);
  });

  it("rejects non-web schemes", () => {
    expect(isExternalHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isExternalHttpUrl("data:text/html,x")).toBe(false);
    expect(isExternalHttpUrl("mailto:a@b.c")).toBe(false);
  });

  it("rejects relative and malformed values", () => {
    expect(isExternalHttpUrl("/paper.pdf")).toBe(false);
    expect(isExternalHttpUrl("#page=2")).toBe(false);
    expect(isExternalHttpUrl("")).toBe(false);
    expect(isExternalHttpUrl("not a url")).toBe(false);
  });
});
