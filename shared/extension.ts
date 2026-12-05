/**
 * Staging of the bundled Chrome extension for the app's "browser extension"
 * dialog.
 *
 * Chrome only installs an unpacked extension through `chrome://extensions`, so
 * the shell cannot finish the job; it does everything up to that point — copy
 * the shipped files to a stable directory and write the pairing file the popup
 * reads on its first run.  The filesystem is injected so the copy/pair
 * sequence can be unit-tested without Electron.
 */

/**
 * Ports the packaged app prefers for its backend.
 *
 * The browser extension probes exactly these (plus dev's 8000), so it can find
 * a launch whose port the shell had to pick.  Keep in sync with
 * `DEFAULT_PORTS` in `chrome-extension/popup.js`.
 */
export const EXTENSION_PORT_CANDIDATES = [47821, 47822, 47823, 47824, 47825];

/** File written next to the staged extension; read by `popup.js`. */
export const PAIRING_FILE = "pairing.json";

export interface PairingPayload {
  api_url: string;
  token: string;
  ports: number[];
}

export interface ExtensionFileSystem {
  /** Whether `path` exists (`fs.existsSync`). */
  exists(path: string): boolean;
  mkdir(path: string, options: { recursive: boolean; mode: number }): Promise<void>;
  /** Recursive copy (`fs.promises.cp`); merges into an existing target. */
  cp(
    source: string,
    target: string,
    options: { recursive: boolean },
  ): Promise<void>;
  writeFile(
    path: string,
    data: string,
    options: { mode: number },
  ): Promise<void>;
}

/**
 * Paths are supplied by the caller (this module imports no path library):
 * `source` and `target` are the extension directories, `sourceManifest` and
 * `pairingPath` the two files it checks and writes.
 */
export interface StageOptions {
  source: string;
  sourceManifest: string;
  target: string;
  pairingPath: string;
  pairing: PairingPayload;
}

export interface StageResult {
  ok: boolean;
  path: string;
  error?: string;
}

/**
 * Copy the bundled extension into *target* and write its pairing file.
 *
 * The target is overwritten file by file and never removed first: Chrome
 * tracks a loaded extension by directory path, so deleting and recreating it
 * would disable the copy the user already installed.  A failed write leaves
 * whatever was there before and reports the error.
 */
export async function stageExtension(
  fs: ExtensionFileSystem,
  { source, sourceManifest, target, pairingPath, pairing }: StageOptions,
): Promise<StageResult> {
  if (!fs.exists(sourceManifest)) {
    return {
      ok: false,
      path: "",
      error: `The bundled extension is missing from this installation (${source}).`,
    };
  }
  try {
    // The staged copy carries a token, so it gets the same protection as the
    // data directory itself.
    await fs.mkdir(target, { recursive: true, mode: 0o700 });
    await fs.cp(source, target, { recursive: true });
    await fs.writeFile(pairingPath, JSON.stringify(pairing, null, 2) + "\n", {
      mode: 0o600,
    });
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, path: target, error: (err as Error).message };
  }
}
