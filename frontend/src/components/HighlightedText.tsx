import { splitHighlight } from "../inboxUtils";

/** Render *text* with case-insensitive occurrences of *query* highlighted. */
export default function HighlightedText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  return (
    <>
      {splitHighlight(text, query).map((part, i) =>
        part.match ? (
          <mark key={i} className="inbox-highlight">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
