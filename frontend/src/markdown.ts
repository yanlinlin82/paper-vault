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
  return DOMPurify.sanitize(html);
}
