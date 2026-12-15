import type { UiCommand } from "./types";

/** Filter/sort payload shared by `navigate` and `set_filter`. */
export interface UiFilters {
  labels?: string[];
  year?: string;
  type?: string;
  preset?: string;
  query?: string;
  date_from?: string;
  date_to?: string;
  sort_by?: string;
  sort_dir?: "asc" | "desc";
  label_include_sub?: boolean;
}

/** The renderer operations a UI command may invoke. */
export interface UiCommandActions {
  navigate: (view: string, filters: UiFilters, selectedKey?: string) => void;
  openPaper: (key: string, sidebarTab?: string) => void;
  activateTab: (key: string) => void;
  closeTabs: (mode: string, key: string) => void;
  setFilter: (filters: UiFilters) => void;
  setSelection: (keys: string[]) => void;
  setPreview: (visible?: boolean, position?: "right" | "bottom") => void;
  setTheme: (theme: string) => void;
  showDialog: (name: string, args?: Record<string, unknown>) => void;
  toast: (message: string, level: string) => void;
  reload: (scope: string) => void;
  capture: () => Promise<unknown>;
  focusWindow: () => Promise<unknown>;
}

const FILTER_KEYS = [
  "year",
  "type",
  "preset",
  "query",
  "date_from",
  "date_to",
  "sort_by",
] as const;

const CLOSE_MODES = new Set(["one", "others", "right", "all"]);
const THEMES = new Set(["light", "dark", "system"]);
const TOAST_LEVELS = new Set(["info", "warning", "error"]);
const RELOAD_SCOPES = new Set(["library", "trash", "inbox", "stats", "all"]);
const DIALOGS = new Set([
  "add-paper",
  "label-manager",
  "label-create",
  "batch-label",
  "batch-download",
  "about",
  "browser-extension",
  "shortcuts",
  "locate",
  "citation-refresh",
  "reindex",
  "duplicates",
]);

/** The data sets a `reload` scope refreshes. */
export interface ReloadTargets {
  library: boolean;
  trash: boolean;
  stats: boolean;
  inbox: boolean;
  /** Sidebar label list plus label badges and row text styles. */
  labels: boolean;
  openTabs: boolean;
  allPapers: boolean;
}

/**
 * Turn a `reload` scope into the fetches the renderer has to run.
 *
 * `library` and `trash` also refresh `stats`, `labels` and `openTabs`: the
 * sidebar counts ("All Papers", the label tree) are derived from
 * `/api/stats` and `/api/labels`, so a write that reached the backend from
 * outside the renderer (MCP, CLI, browser extension) must refresh them
 * together with the list — otherwise the count keeps showing the pre-write
 * total. The same external write can rename/delete labels or move/delete a
 * paper, so label styles and each open tab's paper also have to be refreshed
 * to stay in sync. `stats` and `inbox` do not touch the paper list or tabs.
 * An unknown scope refreshes everything, which is slower but never leaves the
 * UI stale.
 */
export function reloadTargets(scope: string): ReloadTargets {
  switch (scope) {
    case "library":
      return {
        library: true,
        trash: false,
        stats: true,
        inbox: false,
        labels: true,
        openTabs: true,
        allPapers: true,
      };
    case "trash":
      return {
        library: false,
        trash: true,
        stats: true,
        inbox: false,
        labels: true,
        openTabs: true,
        allPapers: true,
      };
    case "stats":
      return {
        library: false,
        trash: false,
        stats: true,
        inbox: false,
        labels: false,
        openTabs: false,
        allPapers: false,
      };
    case "inbox":
      return {
        library: false,
        trash: false,
        stats: false,
        inbox: true,
        labels: false,
        openTabs: false,
        allPapers: false,
      };
    default:
      return {
        library: true,
        trash: true,
        stats: true,
        inbox: true,
        labels: true,
        openTabs: true,
        allPapers: true,
      };
  }
}

/** Extract the well-typed subset of a raw filter object. */
export function readFilters(value: unknown): UiFilters {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const filters: UiFilters = {};
  if (Array.isArray(raw.labels)) filters.labels = raw.labels.map(String);
  for (const key of FILTER_KEYS) {
    if (typeof raw[key] === "string") filters[key] = raw[key] as string;
  }
  if (raw.sort_dir === "asc" || raw.sort_dir === "desc") {
    filters.sort_dir = raw.sort_dir;
  }
  if (typeof raw.label_include_sub === "boolean") {
    filters.label_include_sub = raw.label_include_sub;
  }
  return filters;
}

/**
 * Validate one queued UI command and invoke the matching renderer action.
 *
 * This is the single place where the wire vocabulary is interpreted, so the
 * mapping can be unit-tested without mounting the whole application.
 */
export async function dispatchUiCommand(
  command: UiCommand,
  actions: UiCommandActions,
): Promise<unknown> {
  const args = command.args ?? {};

  switch (command.type) {
    case "navigate": {
      const view = String(args.view ?? "library");
      const filters = readFilters(args.filters);
      const selectedKey =
        typeof args.selected_key === "string" ? args.selected_key : undefined;
      actions.navigate(view, filters, selectedKey);
      return { view };
    }

    case "open_paper": {
      const key = String(args.key ?? "");
      if (!key) throw new Error("key is required");
      const sidebarTab =
        typeof args.sidebar_tab === "string" ? args.sidebar_tab : undefined;
      actions.openPaper(key, sidebarTab);
      return { key };
    }

    case "activate_tab": {
      const key = String(args.key ?? "library");
      actions.activateTab(key);
      return { active: key };
    }

    case "close_tabs": {
      const mode = String(args.mode ?? "one");
      if (!CLOSE_MODES.has(mode)) throw new Error(`Unknown close mode: ${mode}`);
      const key = typeof args.key === "string" ? args.key : "";
      actions.closeTabs(mode, key);
      return { mode };
    }

    case "set_filter": {
      const filters = readFilters(args);
      actions.setFilter(filters);
      return { filters };
    }

    case "set_selection": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      actions.setSelection(keys);
      return { keys };
    }

    case "set_preview": {
      const visible = typeof args.visible === "boolean" ? args.visible : undefined;
      const position =
        args.position === "right" || args.position === "bottom"
          ? args.position
          : undefined;
      actions.setPreview(visible, position);
      return { visible, position };
    }

    case "set_theme": {
      const theme = String(args.theme ?? "system");
      if (!THEMES.has(theme)) throw new Error(`Unknown theme: ${theme}`);
      actions.setTheme(theme);
      return { theme };
    }

    case "show_dialog": {
      const name = String(args.name ?? "");
      if (!DIALOGS.has(name)) throw new Error(`Unknown dialog: ${name}`);
      const extra =
        args.args && typeof args.args === "object"
          ? (args.args as Record<string, unknown>)
          : undefined;
      actions.showDialog(name, extra);
      return { name };
    }

    case "toast": {
      const message = String(args.message ?? "");
      const level = typeof args.level === "string" ? args.level : "info";
      if (!TOAST_LEVELS.has(level)) throw new Error(`Unknown toast level: ${level}`);
      actions.toast(message, level);
      return { message };
    }

    case "reload": {
      const scope = String(args.scope ?? "all");
      if (!RELOAD_SCOPES.has(scope)) throw new Error(`Unknown reload scope: ${scope}`);
      actions.reload(scope);
      return { scope };
    }

    case "capture":
      return await actions.capture();

    case "focus_window":
      await actions.focusWindow();
      return {};

    default:
      throw new Error(`Unknown UI command: ${command.type}`);
  }
}
