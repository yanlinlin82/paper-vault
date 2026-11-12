import type { AuthorName, Paper } from "./types";

/**
 * Structured author-name utilities.
 *
 * Mirrors the backend `authors.py` logic so the UI can render and edit a
 * paper's authors as a list of people, instead of exposing the raw BibTeX
 * `and`-separated string. All functions here accept the common name forms used
 * in scientific literature management:
 *   - `Family, Given` (BibTeX standard)
 *   - `Given Family` (natural order)
 *   - `{Corporate Organization}` (braced literal names)
 *   - single-letter initials (`Smith, J.`)
 *   - multi-word family names (`van der Waals, Johannes`)
 *   - `and`-separated lists, plus legacy comma-separated lists
 */

const SUFFIXES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "v",
  "vi",
  "vii",
  "viii",
  "ix",
]);

function stripWrapping(value: string): string {
  let v = value.trim();
  while (v.length >= 2 && v[0] === "{" && v[v.length - 1] === "}") {
    v = v.slice(1, -1).trim();
  }
  while (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    v = v.slice(1, -1).trim();
  }
  return v;
}

function scanTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inQuotes = false;
  const sepLower = sep.toLowerCase();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== "\\") inQuotes = !inQuotes;
    if (!inQuotes) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (!inQuotes && depth === 0 && text.slice(i, i + sep.length).toLowerCase() === sepLower) {
      parts.push(current.trim());
      current = "";
      i += sep.length - 1;
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function isInitial(token: string): boolean {
  const t = token.trim().replace(/\.$/, "");
  return t.length === 1;
}

function isSuffix(token: string): boolean {
  return SUFFIXES.has(token.trim().replace(/\.$/, "").toLowerCase());
}

export function splitAuthorList(authorStr: string): string[] {
  const text = (authorStr || "").trim();
  if (!text) return [];

  const out = scanTopLevel(text, " and ");
  if (out.length > 1) return out.filter((s) => s);

  // No "and": a single "Family, Given" has exactly one top-level comma.
  const commaParts = scanTopLevel(text, ",").filter((s) => s);
  if (commaParts.length >= 3) {
    // "Family, Suffix, Given" is one person, not three authors.
    if (commaParts.length === 3 && isSuffix(commaParts[1])) return [text];
    return commaParts;
  }
  return [text];
}

function compactName(parts: Record<string, string>): AuthorName {
  const out: AuthorName = {};
  for (const [k, v] of Object.entries(parts)) {
    if (v) out[k as keyof AuthorName] = v as any;
  }
  return out;
}

export function parseOneAuthor(segment: string): AuthorName {
  const raw = segment.trim();
  if (!raw) return {};

  const inner = stripWrapping(raw);
  // Braced literal / corporate name.
  if (inner !== raw && inner && !inner.includes(",")) return { name: inner };

  if (inner.includes(",")) {
    const [familyPart, rest] = inner.split(",");
    const family = familyPart.trim();
    const restTrim = rest.trim();
    if (!restTrim) return { family };
    const tokens = restTrim.split(" ");
    let suffix = "";
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (isSuffix(tokens[i])) {
        suffix = tokens[i];
        tokens.splice(i, 1);
      } else break;
    }
    return compactName({ family, given: tokens.join(" "), suffix });
  }

  // Natural order "Given Family" or a mononym.
  const tokens = inner.split(" ");
  if (tokens.length === 1) return { name: inner };
  if (isInitial(tokens[tokens.length - 1])) {
    return compactName({
      family: tokens.slice(0, -1).join(" "),
      given: tokens[tokens.length - 1],
    });
  }
  return compactName({
    family: tokens[tokens.length - 1],
    given: tokens.slice(0, -1).join(" "),
  });
}

export function parseAuthors(authorStr: string): AuthorName[] {
  return splitAuthorList(authorStr).map(parseOneAuthor);
}

export function formatOneAuthor(a: AuthorName): string {
  if (a.name) return `{${a.name}}`;
  if (!a.family) return a.given || a.name || "";
  const family = a.prefix ? `${a.prefix} ${a.family}` : a.family;
  const parts = [family];
  if (a.given) {
    const given = a.suffix ? `${a.given} ${a.suffix}` : a.given;
    parts.push(given);
  }
  return parts.join(", ");
}

export function formatAuthors(authors: AuthorName[]): string {
  return authors
    .filter((a) => a.name || a.family || a.given || a.prefix || a.suffix)
    .map(formatOneAuthor)
    .join(" and ");
}

export function formatOneAuthorDisplay(a: AuthorName): string {
  if (a.name) return a.name;
  if (a.family && a.given) return `${a.family}, ${a.given}`;
  return a.family || a.given || "";
}

export function formatAuthorsDisplay(
  authors: AuthorName[],
  maxAuthors = 3,
): string {
  if (!authors.length) return "";
  const shown = authors.slice(0, maxAuthors).map(formatOneAuthorDisplay);
  const tail = authors.length > maxAuthors ? " et al." : "";
  return `${shown.join("; ")}${tail}`;
}

/** Best-effort author list for a paper: prefers structured, falls back to parse. */
export function paperAuthors(paper: Paper): AuthorName[] {
  if (paper.authors && paper.authors.length) return paper.authors;
  return parseAuthors(paper.author || "");
}
