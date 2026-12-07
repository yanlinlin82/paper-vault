import { LABEL_COLOR_NAMES } from "../labelColors";

interface Props {
  /** Selected palette name, or "" for "no row text colour". */
  value: string;
  onChange: (color: string) => void;
}

/**
 * Palette picker for a label's row-text colour.
 *
 * Mirrors the badge picker but previews the colour as text ("Aa"), because a
 * text colour cannot be shown as a filled dot.  Choosing "off" clears it.
 */
export default function RowTextColorPicker({ value, onChange }: Props) {
  return (
    <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
      {LABEL_COLOR_NAMES.map((c) => (
        <span
          key={c}
          className={`row-accent-${c}`}
          style={{
            width: "22px",
            height: "22px",
            borderRadius: "3px",
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: "12px",
            fontWeight: 600,
            color: "var(--row-accent)",
            background: "var(--bg-tertiary)",
            border:
              value === c
                ? "2px solid var(--text-primary)"
                : "2px solid transparent",
          }}
          onClick={() => onChange(c)}
          title={`${c} row text`}
        >
          Aa
        </span>
      ))}
      <span
        style={{
          width: "22px",
          height: "22px",
          borderRadius: "3px",
          cursor: "pointer",
          border: !value
            ? "2px solid var(--text-primary)"
            : "2px solid var(--border-color)",
          background: "var(--bg-tertiary)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "10px",
          color: "var(--text-muted)",
        }}
        onClick={() => onChange("")}
        title="No row text color"
      >
        off
      </span>
    </div>
  );
}
