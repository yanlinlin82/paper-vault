import { describe, it, expect } from "vitest";

import { TABLE_WRAPPER_CLASS, renderMarkdown } from "../markdown";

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

describe("table wrapper", () => {
  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |\n";

  it("wraps a table in a scroll container", () => {
    const html = renderMarkdown(table);
    expect(html).toContain(`<div class="${TABLE_WRAPPER_CLASS}"><table>`);
    expect(html.trim().endsWith("</table></div>")).toBe(true);
  });

  it("wraps every table and leaves the rest of the output alone", () => {
    const html = renderMarkdown(`before\n\n${table}\nmid\n\n${table}\nafter`);
    expect(html.match(new RegExp(TABLE_WRAPPER_CLASS, "g"))).toHaveLength(2);
    expect(html).toContain("<p>before</p>");
    expect(html).toContain("<p>after</p>");
  });

  it("leaves output without tables untouched", () => {
    expect(renderMarkdown("**bold**")).toBe("<p><strong>bold</strong></p>\n");
  });

  it("still strips script content", () => {
    const html = renderMarkdown("<script>alert(1)</script>\n\n" + table);
    expect(html).not.toContain("<script");
    expect(html).toContain(TABLE_WRAPPER_CLASS);
  });
});
