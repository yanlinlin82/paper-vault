import { defineConfig } from "@playwright/test";

/**
 * Playwright configuration for Paper Vault e2e tests.
 *
 * Tests always run against **built** artifacts (frontend dist / packaged
 * Electron), never against dev servers.  Data is stored in an isolated
 * temporary directory created by the test runner scripts.
 *
 * Environment variables set by the runner scripts:
 *   E2E_BASE_URL   — URL of the web app under test (web mode)
 *   E2E_DATA_DIR   — path to the isolated data directory (both modes)
 *   E2E_ELECTRON   — set to "1" when running in Electron mode
 */
export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL || "http://localhost:4173",
    headless: true,
    viewport: { width: 1280, height: 800 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        // Use the built-in Playwright headless shell if available,
        // otherwise fall back to the system Chromium.
        launchOptions: {
          executablePath:
            process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
        },
      },
    },
  ],
});
