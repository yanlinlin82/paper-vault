/**
 * Cross-runtime helpers for the Electron shell.
 *
 * Kept free of Node built-ins so the logic can be unit-tested directly.
 */

export interface PythonCommand {
  cmd: string;
  args: string[];
}

/** Join path segments using the platform's separator. */
export function joinForPlatform(platform: string, ...parts: string[]): string {
  const separator = platform === "win32" ? "\\" : "/";
  return parts
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (index === 0) return part.replace(/[\\/]+$/, "");
      return part.replace(/^[\\/]+/, "").replace(/[\\/]+$/, "");
    })
    .join(separator);
}

/**
 * Resolve how to launch the Python backend.
 *
 * Prefers a project-local venv (with the correct Windows layout) and falls
 * back to `uv run --extra server`.
 */
export function resolvePythonCommand(
  projectRoot: string,
  platform: string,
  exists: (candidate: string) => boolean,
): PythonCommand {
  const venvPython =
    platform === "win32"
      ? joinForPlatform(platform, projectRoot, ".venv", "Scripts", "python.exe")
      : joinForPlatform(platform, projectRoot, ".venv", "bin", "python3");

  if (exists(venvPython)) {
    return { cmd: venvPython, args: ["-m", "uvicorn"] };
  }

  const cmd = platform === "win32" ? "uv.cmd" : "uv";
  return { cmd, args: ["run", "--extra", "server", "python", "-m", "uvicorn"] };
}

export const PROBE_STEP_MS = 500;
export const PROBE_SLOW_STEP_MS = 1000;
export const PROBE_MAX_STEP_MS = 2000;
/** A first launch may create a venv and download wheels; allow several minutes. */
export const PROBE_TOTAL_MS = 5 * 60 * 1000;

/** Delay before the next readiness probe, growing as startup drags on. */
export function probeDelay(elapsedMs: number): number {
  if (elapsedMs < 10_000) return PROBE_STEP_MS;
  if (elapsedMs < 60_000) return PROBE_SLOW_STEP_MS;
  return PROBE_MAX_STEP_MS;
}

export function probeTimedOut(elapsedMs: number): boolean {
  return elapsedMs >= PROBE_TOTAL_MS;
}

/**
 * Whether a failed backend start should be retried.
 *
 * Only an early exit is retryable: the port was picked a moment earlier, so a
 * different port may succeed.  A readiness timeout is not retried (the child
 * may still be alive and spawning a second one would race).
 */
export function shouldRetryBackendStart(
  retryable: boolean,
  attempt: number,
  totalAttempts: number,
): boolean {
  return retryable && attempt < totalAttempts;
}

export const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;
export const MAX_ATTACHMENT_BATCH_BYTES = 500 * 1024 * 1024;

/**
 * Attachment picker size policy.
 *
 * The renderer receives selected files as base64 through IPC, so an unbounded
 * read would multiply memory use.  Reject anything over the per-file or
 * batch budget before reading it.
 */
export function attachmentWithinLimits(size: number, already: number): boolean {
  return (
    size >= 0 &&
    size <= MAX_ATTACHMENT_BYTES &&
    already + size <= MAX_ATTACHMENT_BATCH_BYTES
  );
}

/**
 * True when `filePath` is `dir` or inside it, accepting either slash style.
 *
 * Packaged `file:` URLs use `/` even on Windows, while `rendererDir` uses
 * `\`, so both sides are normalized and drive-letter paths are compared
 * without the URL's leading slash.
 */
export function isPathWithinDir(filePath: string, dir: string): boolean {
  const normalize = (value: string): string =>
    value
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .replace(/\/+$/, "");
  const candidate = normalize(filePath);
  const root = normalize(dir);
  if (!root) return false;
  return candidate === root || candidate.startsWith(`${root}/`);
}

export const UI_STATE_KEYS: ReadonlySet<string> = new Set([
  "preview-panel-pos",
  "preview-panel-size",
  "preview-visible",
  "sidebar-collapsed",
  "open-tabs",
  "active-tab-id",
  "pdf-dark-mode",
  "pdfjs-history",
  "theme",
  "zoom",
  "sidebar-width",
  "paper-sidebar-width",
  "paper-sidebar-open",
  "last-paper-sidebar-width",
  "page-size",
  "agent-open",
  "agent-width",
  "agent-height",
  "agent-expanded",
  "agent-dock",
  "inbox-entry-stars",
  "inbox-col-widths",
  "attach-file-dir",
]);

/** Per-document keys; the suffix is the document's local-storage key. */
export const UI_STATE_KEY_PREFIXES: readonly string[] = [
  "pdf-zoom:",
  "pdf-pinned:",
];

const MAX_UI_STATE_KEY_LENGTH = 512;

/** Only keys the renderer actually persists may reach the UI-state file. */
export function isUiStateKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length > MAX_UI_STATE_KEY_LENGTH) {
    return false;
  }
  if (UI_STATE_KEYS.has(key)) return true;
  return UI_STATE_KEY_PREFIXES.some(
    (prefix) => key.startsWith(prefix) && key.length > prefix.length,
  );
}
