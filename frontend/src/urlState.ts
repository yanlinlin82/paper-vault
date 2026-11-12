export type View =
  | "library"
  | "trash"
  | "calendar"
  | "inbox"
  | "inbox-archived";

export interface URLState {
  view: View;
  filterYear: string | null;
  filterType: string | null;
  filterLabel: string | null;
  filterPreset: string | null;
  selectedKey: string | null;
}

/**
 * `decodeURIComponent` that leaves a malformed escape untouched.
 *
 * Hash parsing runs at module scope; a `URIError` here would blank the app.
 */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parse the current URL hash into app state.
 */
export function parseHash(): URLState {
  const hash = window.location.hash;
  if (!hash || hash === "#" || hash === "#all") {
    return {
      view: "library",
      filterYear: null,
      filterType: null,
      filterLabel: null,
      filterPreset: null,
      selectedKey: null,
    };
  }

  const raw = hash.replace(/^#/, "");
  const parts = raw.split("/");

  const segment = parts[0];
  let view: View = "library";
  let selectedKey: string | null = null;
  let filterLabel: string | null = null;
  let filterYear: string | null = null;
  let filterType: string | null = null;
  let filterPreset: string | null = null;

  if (segment === "calendar") {
    view = "calendar";
  } else if (segment === "inbox-archived") {
    view = "inbox-archived";
  } else if (segment === "inbox") {
    view = "inbox";
  } else if (segment === "trash") {
    view = "trash";
    selectedKey = parts[1] ? safeDecode(parts[1]) : null;
  } else if (segment === "label") {
    filterLabel = parts[1] ? safeDecode(parts[1]) : null;
    selectedKey = parts[2] ? safeDecode(parts[2]) : null;
  } else if (segment === "year") {
    filterYear = parts[1] || null;
    selectedKey = parts[2] || null;
  } else if (segment === "type") {
    filterType = parts[1] || null;
    selectedKey = parts[2] || null;
  } else if (segment === "preset") {
    filterPreset = parts[1] || null;
    selectedKey = parts[2] ? safeDecode(parts[2]) : null;
  } else if (segment === "all") {
    selectedKey = parts[1] ? safeDecode(parts[1]) : null;
  }
  // else unknown segment → default view

  return {
    view,
    filterYear,
    filterType,
    filterLabel,
    filterPreset,
    selectedKey,
  };
}

/**
 * Build a URL hash string from app state.
 */
export function buildHash(state: URLState): string {
  const {
    view,
    filterLabel,
    filterYear,
    filterType,
    filterPreset,
    selectedKey,
  } = state;

  if (view === "calendar") {
    return "#calendar";
  }

  if (view === "inbox") {
    return "#inbox";
  }
  if (view === "inbox-archived") {
    return "#inbox-archived";
  }

  if (view === "trash") {
    return selectedKey ? `#trash/${encodeURIComponent(selectedKey)}` : "#trash";
  }

  if (filterLabel) {
    const base = `#label/${encodeURIComponent(filterLabel)}`;
    return selectedKey ? `${base}/${encodeURIComponent(selectedKey)}` : base;
  }

  if (filterYear) {
    const base = `#year/${encodeURIComponent(filterYear)}`;
    return selectedKey ? `${base}/${encodeURIComponent(selectedKey)}` : base;
  }

  if (filterType) {
    const base = `#type/${encodeURIComponent(filterType)}`;
    return selectedKey ? `${base}/${encodeURIComponent(selectedKey)}` : base;
  }

  if (filterPreset) {
    const base = `#preset/${encodeURIComponent(filterPreset)}`;
    return selectedKey ? `${base}/${encodeURIComponent(selectedKey)}` : base;
  }

  return selectedKey ? `#all/${encodeURIComponent(selectedKey)}` : "#all";
}
