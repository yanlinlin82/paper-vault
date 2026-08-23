import { useState } from "react";
import type { AuthorName } from "../types";
import {
  formatAuthors,
  formatAuthorsDisplay,
  parseAuthors,
  parseOneAuthor,
} from "../authorNames";

interface AuthorEditorProps {
  authors: AuthorName[];
  onChange: (authors: AuthorName[]) => void;
  disabled?: boolean;
}

/**
 * Structured author editor.
 *
 * Presents a paper's authors as an editable list. Each author can be edited as
 * a person (given / family fields) or as a single full / literal name (for
 * organizations, or personal names where the given/family split is not known).
 * Converting between the two is non-destructive: the hidden representation is
 * kept and restored, so toggling back does not lose data.
 *
 * Other features: add / remove / reorder authors, and paste a raw author string
 * (BibTeX or natural order) which is parsed into the individual rows.
 */
export default function AuthorEditor({
  authors,
  onChange,
  disabled = false,
}: AuthorEditorProps) {
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState("");

  // Update one author. Keys set to `undefined` remove the field, so toggling
  // modes truly clears the representation the user is no longer editing while
  // keeping the other one intact (non-destructive).
  const update = (index: number, patch: Partial<AuthorName>) => {
    const next = authors.map((a, i) => {
      if (i !== index) return a;
      const merged: Record<string, unknown> = { ...a, ...patch };
      for (const k of Object.keys(patch)) {
        if (merged[k] === undefined) delete merged[k];
      }
      return merged as AuthorName;
    });
    onChange(next);
  };

  const remove = (index: number) => {
    onChange(authors.filter((_, i) => i !== index));
  };

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= authors.length) return;
    const next = [...authors];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const addAuthor = () => {
    onChange([...authors, {}]);
  };

  const applyPaste = () => {
    const parsed = parseAuthors(pasteText);
    if (parsed.length) {
      onChange(parsed);
      setPasteText("");
      setPasteMode(false);
    }
  };

  // Switch a person row to a single full/literal name. Keeps the given/family
  // so toggling back restores them (important for multi-word family names).
  const toNameMode = (index: number) => {
    const a = authors[index];
    const combined = [a.given, a.family].filter(Boolean).join(" ").trim();
    update(index, { name: combined, given: a.given, family: a.family });
  };

  // Switch a single full/literal name row to a person. If the name is unchanged
  // from the combined given/family, restore them verbatim; otherwise parse the
  // current name. A name with a single token (a mononym, or a name with no
  // known given/family split) is kept as the family-only person form.
  const toPersonMode = (index: number) => {
    const a = authors[index];
    if (!a.name) return;
    const combined = [a.given, a.family].filter(Boolean).join(" ").trim();
    if (combined && combined === a.name.trim()) {
      update(index, { name: undefined });
      return;
    }
    const parsed = parseOneAuthor(a.name);
    if (parsed.name && !parsed.family && !parsed.given) {
      // Single-token name with no split → a person with only a family name.
      update(index, { name: undefined, family: a.name });
    } else {
      update(index, { name: undefined, family: parsed.family, given: parsed.given });
    }
  };

  const preview = formatAuthors(authors);
  const display = formatAuthorsDisplay(authors);

  return (
    <div className="author-editor">
      <div className="author-editor-rows">
        {authors.map((a, i) => {
          const nameMode = a.name !== undefined;
          return (
            <div className="author-editor-row" key={i}>
              <div className="author-editor-inputs">
                {nameMode ? (
                  <>
                    <input
                      className="dialog-input author-editor-corporate"
                      type="text"
                      placeholder="Full name / organization"
                      value={a.name || ""}
                      onChange={(e) => update(i, { name: e.target.value })}
                      disabled={disabled}
                    />
                    <button
                      type="button"
                      className="btn btn-small"
                      title="Split into given / family names"
                      disabled={disabled}
                      onClick={() => toPersonMode(i)}
                    >
                      Person
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      className="dialog-input"
                      type="text"
                      placeholder="Given name (e.g. Huiqian)"
                      value={a.given || ""}
                      onChange={(e) => update(i, { given: e.target.value })}
                      disabled={disabled}
                    />
                    <input
                      className="dialog-input"
                      type="text"
                      placeholder={
                        a.given
                          ? "Family name (e.g. Hu)"
                          : "Family name (or full name)"
                      }
                      value={a.family || ""}
                      onChange={(e) => update(i, { family: e.target.value })}
                      disabled={disabled}
                    />
                    <button
                      type="button"
                      className="btn btn-small"
                      title="Enter as a single full / literal name"
                      disabled={disabled}
                      onClick={() => toNameMode(i)}
                    >
                      Name
                    </button>
                  </>
                )}
              </div>
              <div className="author-editor-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  title="Move up"
                  disabled={disabled || i === 0}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  title="Move down"
                  disabled={disabled || i === authors.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-small btn-danger"
                  title="Remove author"
                  disabled={disabled}
                  onClick={() => remove(i)}
                >
                  ✕
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="author-editor-toolbar">
        <button
          type="button"
          className="btn btn-small"
          disabled={disabled}
          onClick={addAuthor}
        >
          + Add author
        </button>
        <button
          type="button"
          className="btn btn-small"
          disabled={disabled}
          onClick={() => {
            setPasteMode((v) => !v);
            setPasteText("");
          }}
        >
          {pasteMode ? "Cancel paste" : "Paste raw string"}
        </button>
      </div>

      {pasteMode && (
        <div className="author-editor-paste">
          <textarea
            className="dialog-input"
            placeholder={"Paste an author string, e.g.\nHu, Huiqian and Zhao, Huanbin and Lu, Yue\nor\nHuiqian Hu, Juan Zhao"}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            disabled={disabled}
            style={{ minHeight: "56px", resize: "vertical" }}
          />
          <div className="author-editor-paste-actions">
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={disabled || !pasteText.trim()}
              onClick={applyPaste}
            >
              Parse & replace
            </button>
          </div>
        </div>
      )}

      {display && (
        <div className="author-editor-preview">
          <span className="author-editor-preview-label">Preview:</span>
          <span className="author-editor-preview-value">{display}</span>
        </div>
      )}
      {preview && (
        <div className="author-editor-preview author-editor-preview-bibtex">
          <span className="author-editor-preview-label">BibTeX:</span>
          <span className="author-editor-preview-value">{preview}</span>
        </div>
      )}
    </div>
  );
}
