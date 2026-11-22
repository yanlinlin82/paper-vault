import type { MetaField } from "../paperDetailUtils";

/** Read-only metadata rows for the Info tab. */
export default function MetaFieldList({ fields }: { fields: MetaField[] }) {
  return (
    <>
      {fields
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <div className="detail-field" key={label}>
            <span className="field-label">{label}</span>
            <span className="field-value">
              {label === "DOI" && value ? (
                <a
                  href={`https://doi.org/${value}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {value}
                </a>
              ) : label === "URL" && value ? (
                <a href={value} target="_blank" rel="noopener noreferrer">
                  {value}
                </a>
              ) : (
                value
              )}
            </span>
          </div>
        ))}
    </>
  );
}
