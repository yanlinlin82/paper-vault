/**
 * Atomic, serialized UI-state helpers for the Electron shell.
 *
 * `ui-state.json` is read-modify-written from IPC handlers, so concurrent
 * saves in the same process must be serialized per file — otherwise one
 * handler overwrites the other's key. Writes go through a uniquely named
 * temp file and a rename, so a concurrent reader never sees a partial file.
 */

import fs from "fs";

let tempCounter = 0;
const pendingSaves = new Map<string, Promise<void>>();

function uniqueTempPath(filePath: string): string {
  tempCounter += 1;
  return `${filePath}.${process.pid}.${Date.now()}.${tempCounter}.tmp`;
}

export function writeFileAtomicSync(filePath: string, content: string): void {
  const tmp = uniqueTempPath(filePath);
  try {
    fs.writeFileSync(tmp, content, "utf-8");
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // The temp file may never have been created; report the original error.
    }
    throw error;
  }
}

export async function writeFileAtomic(
  filePath: string,
  content: string,
): Promise<void> {
  const tmp = uniqueTempPath(filePath);
  try {
    await fs.promises.writeFile(tmp, content, "utf-8");
    await fs.promises.rename(tmp, filePath);
  } catch (error) {
    await fs.promises.unlink(tmp).catch(() => undefined);
    throw error;
  }
}

/** Run *task* after any earlier save to the same file has settled. */
function enqueueSave<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = pendingSaves.get(filePath) ?? Promise.resolve();
  const result = previous.then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  pendingSaves.set(filePath, tail);
  void tail.then(() => {
    if (pendingSaves.get(filePath) === tail) pendingSaves.delete(filePath);
  });
  return result;
}

/**
 * Read-modify-write one key of a JSON state file.
 *
 * A missing file is the normal first-run case; any other read/parse error
 * (including corrupt JSON) leaves the file untouched and returns false.
 */
export async function saveUiStateKey(
  filePath: string,
  key: string,
  data: unknown,
): Promise<boolean> {
  return enqueueSave(filePath, async () => {
    try {
      let state: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(
          await fs.promises.readFile(filePath, "utf-8"),
        ) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("ui state file is not a JSON object");
        }
        state = parsed as Record<string, unknown>;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      state[key] = data;
      await writeFileAtomic(
        filePath,
        JSON.stringify(state, null, 2) + "\n",
      );
      return true;
    } catch {
      return false;
    }
  });
}

export async function loadUiStateKey(
  filePath: string,
  key: string,
): Promise<unknown> {
  try {
    const state = JSON.parse(
      await fs.promises.readFile(filePath, "utf-8"),
    ) as unknown;
    if (!state || typeof state !== "object" || Array.isArray(state)) {
      return null;
    }
    return (state as Record<string, unknown>)[key] ?? null;
  } catch {
    return null;
  }
}
