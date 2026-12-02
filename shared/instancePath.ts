/**
 * Discovery-file path rules for the Electron shell.
 *
 * Kept free of Node built-ins (like `shared/runtime.ts`) so the rule can be
 * unit-tested, and mirrored exactly by `backend/paper_vault/instance.py`.
 */

import { joinForPlatform } from "./runtime";

export interface InstanceEnv {
  PAPER_VAULT_INSTANCE_FILE?: string;
  XDG_RUNTIME_DIR?: string;
}

/**
 * Resolve the discovery file path.
 *
 * Order: explicit override, XDG runtime dir, then the user state dir.
 */
export function instanceFilePath(
  env: InstanceEnv,
  home: string,
  platform = "linux",
): string {
  const override = env.PAPER_VAULT_INSTANCE_FILE;
  if (override) return override;

  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime) {
    return joinForPlatform(platform, runtime, "paper-vault", "instance.json");
  }

  return joinForPlatform(
    platform,
    home,
    ".local",
    "state",
    "paper-vault",
    "instance.json",
  );
}
