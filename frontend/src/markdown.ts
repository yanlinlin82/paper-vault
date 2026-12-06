import { marked } from "marked";
import DOMPurify from "dompurify";

/**
 * Render Markdown and sanitize the resulting HTML.
 *
 * Notes, AI output, and translated abstracts can contain model- or
 * publisher-controlled HTML, so raw HTML must never reach
 * `dangerouslySetInnerHTML` unmodified.
 */
export function renderMarkdown(text: string | null | undefined): string {
  const html = marked.parse(text ?? "", { async: false }) as string;
  return wrapMarkdownTables(DOMPurify.sanitize(html));
}

/** Class of the scroll container wrapped around every Markdown table. */
export const TABLE_WRAPPER_CLASS = "md-table-wrap";

/**
 * Wrap each `<table>` in a scroll container.
 *
 * A wide table has to scroll horizontally, but `display: block` on the table
 * itself turns every section into its own anonymous table: the header then
 * stops lining up with the body. Wrapping keeps real table layout and puts the
 * overflow on the wrapper instead.
 */
export function wrapMarkdownTables(html: string): string {
  if (!html.includes("<table")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const table of Array.from(template.content.querySelectorAll("table"))) {
    const wrapper = document.createElement("div");
    wrapper.className = TABLE_WRAPPER_CLASS;
    table.replaceWith(wrapper);
    wrapper.appendChild(table);
  }
  return template.innerHTML;
}
