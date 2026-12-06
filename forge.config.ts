import type { ForgeConfig } from "@electron-forge/shared-types";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { cp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// @electron/packager copies each extraResource string to resources/<basename>,
// which would flatten backend/paper_vault to resources/paper_vault. The shipped
// pyproject.toml declares packages = ["backend/paper_vault"], so stage the
// package under a `backend` directory and ship that directory instead.
const STAGED_BACKEND_DIR = ".vite/forge-extra/backend";

async function stageBackendPackage(): Promise<void> {
  await rm(STAGED_BACKEND_DIR, { recursive: true, force: true });
  await cp("backend/paper_vault", join(STAGED_BACKEND_DIR, "paper_vault"), {
    recursive: true,
  });
}

/** Whether an external binary is available on PATH. */
function hasBin(name: string): boolean {
  try {
    return spawnSync("which", [name], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

const isLinux = process.platform === "linux";
// MakerDeb needs dpkg + fakeroot and MakerRpm needs rpmbuild; these are not
// available on every Linux distro (e.g. Gentoo). When they are missing, skip
// the corresponding maker and fall back to a plain ZIP so `npm run make`
// still produces a Linux artifact.
const canBuildDeb = isLinux && hasBin("dpkg") && hasBin("fakeroot");
// Debian/Ubuntu patched rpmbuild to run %install inside
// BUILD/<name>-<version>-build, while the spec electron-installer-redhat
// generates copies `usr/*` relative to BUILD/. rpmbuild is installed there, so
// the binary check alone is not enough; such hosts opt out explicitly.
const skipRpm = process.env.PAPER_VAULT_SKIP_RPM === "1";
const canBuildRpm = isLinux && hasBin("rpmbuild") && !skipRpm;

const config: ForgeConfig = {
  packagerConfig: {
    name: "Paper Vault",
    executableName: "paper-vault",
    icon: "assets/icon",
    extraResource: [
      STAGED_BACKEND_DIR,
      "assets",
      // The unpacked Chrome extension, staged by the in-app "browser
      // extension" dialog (electron/main.ts installExtension()).
      "chrome-extension",
      // The agent extension loaded into the panel's `pi` process
      // (agent/pv-agent.ts, see docs/embedded-agent.md).
      "agent",
      "pyproject.toml",
      "uv.lock",
      "README.md",
    ],
    beforeCopyExtraResources: [stageBackendPackage],
  },
  makers: [
    new MakerZIP({}, ["darwin"]),
    ...(canBuildDeb
      ? [
          new MakerDeb({
            options: {
              icon: "assets/icon.png",
              categories: ["Science"],
            },
          }),
        ]
      : []),
    ...(canBuildRpm ? [new MakerRpm({})] : []),
    ...(isLinux && !canBuildDeb && !canBuildRpm
      ? [new MakerZIP({}, ["linux"])]
      : []),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: "electron/main.ts",
          config: "vite.main.config.ts",
        },
        {
          entry: "electron/preload.js",
          config: "vite.preload.config.ts",
        },
      ],
      renderer: [
        {
          name: "main_window",
          config: "vite.renderer.config.ts",
        },
      ],
    }),
  ],
};

export default config;
