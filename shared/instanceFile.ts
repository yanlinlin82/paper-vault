/**
 * Discovery-file lifecycle for the Electron shell.
 *
 * The filesystem is injected so the write/remove sequence can be unit-tested
 * without Electron, and so a failure stays local to the caller.
 */

export interface InstancePayload {
  schema: number;
  app: string;
  version: string;
  pid: number;
  api_url: string;
  api_token: string;
  data_dir: string;
  started_at: string;
}

export interface InstanceFileSystem {
  mkdirSync(
    path: string,
    options: { recursive: boolean; mode: number },
  ): void;
  writeFileSync(
    path: string,
    data: string,
    options: { mode: number },
  ): void;
  renameSync(oldPath: string, newPath: string): void;
  chmodSync(path: string, mode: number): void;
  unlinkSync(path: string): void;
}

/**
 * Write the discovery file atomically with owner-only permissions.
 *
 * ``directory`` is passed separately so this module needs no path library.
 */
export function writeInstanceFile(
  target: string,
  directory: string,
  payload: InstancePayload,
  fs: InstanceFileSystem,
): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  const tmp = `${target}.${payload.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", {
    mode: 0o600,
  });
  fs.renameSync(tmp, target);
  fs.chmodSync(target, 0o600);
}

/** Remove the discovery file; a missing file is not an error. */
export function removeInstanceFile(
  target: string,
  fs: InstanceFileSystem,
): void {
  try {
    fs.unlinkSync(target);
  } catch {
    // Absent or already removed: nothing to do.
  }
}
