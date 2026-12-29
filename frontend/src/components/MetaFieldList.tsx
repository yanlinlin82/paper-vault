import type { MetaField } from "../paperDetailUtils";
import { isExternalHttpUrl } from "../urlSafety";

/** Read-only metadata rows for the Info tab. */
export default function MetaFieldList({ fields }: { fields: MetaField[] }) {
  return (
    <>
      {fields.map(([label, value]) => {
        if (!value || (Array.isArray(value) && value.length === 0)) return null;
        return (
          <div className="detail-field" key={label}>
            <span className="field-label">{label}</span>
            <span className="field-value">
              {label === "DOI" && typeof value === "string" ? (
                <a
                  href={`https://doi.org/${value}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {value}
                </a>
              ) : label === "URL" ? (
                <span className="meta-field-urls">
                  {(Array.isArray(value) ? value : [value]).map((url) => (
                    <span className="meta-field-url" key={url}>
                      {isExternalHttpUrl(url) ? (
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          {url}
                        </a>
                      ) : (
                        url
                      )}
                    </span>
                  ))}
                </span>
              ) : Array.isArray(value) ? (
                value.join(", ")
              ) : (
                value
              )}
            </span>
          </div>
        );
      })}
    </>
  );
}
