import { describe, it, expect } from "vitest";

import { renderMarkdown } from "../markdown";

describe("renderMarkdown", () => {
  it("renders safe Markdown", () => {
    const html = renderMarkdown("**bold** and [link](https://example.com)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://example.com"');
  });

  it("removes script tags and event handlers", () => {
    const html = renderMarkdown(
      '<img src="x" onerror="alert(1)"><script>alert(1)</script>',
    );
    const lowered = html.toLowerCase();
    expect(lowered).not.toContain("<script");
    expect(lowered).not.toContain("onerror");
  });

  it("removes javascript URLs", () => {
    const html = renderMarkdown("[click](javascript:alert(1))");
    expect(html.toLowerCase()).not.toContain("javascript:");
  });

  it("returns an empty string for null input", () => {
    expect(renderMarkdown(null)).toBe("");
  });
});
