import type { ForgeConfig } from "@electron-forge/shared-types";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { spawnSync } from "node:child_process";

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
const canBuildRpm = isLinux && hasBin("rpmbuild");

const config: ForgeConfig = {
  packagerConfig: {
    name: "Paper Vault",
    executableName: "paper-vault",
    icon: "assets/icon",
    extraResource: [
      "backend/paper_vault",
      "pyproject.toml",
      "uv.lock",
      "README.md",
    ],
  },
  makers: [
    new MakerSquirrel({}),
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
