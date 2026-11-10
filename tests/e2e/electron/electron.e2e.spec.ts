import { test, expect, _electron as electron } from "@playwright/test";
import type { ElectronApplication, Page } from "playwright";

/**
 * End-to-end tests for the Paper Vault Electron app.
 *
 * These tests launch the packaged app with an isolated data directory and
 * verify the app's core functionality.  Run them through
 * tests/e2e/scripts/test-electron.sh, which resolves the executable and seeds
 * the data directory.
 */

const EXECUTABLE = process.env.E2E_EXECUTABLE || process.env.E2E_APPIMAGE;
const DATA_DIR = process.env.E2E_DATA_DIR;

test.describe("Paper Vault Electron App", () => {
  // Shared app instance — tests run in serial order
  let electronApp: ElectronApplication;
  let appPage: Page;

  test.beforeAll(async () => {
    // Fail loudly instead of silently skipping: a green run with zero tests
    // is worse than an explicit error.
    if (!EXECUTABLE) {
      throw new Error(
        "E2E_EXECUTABLE is not set; run tests/e2e/scripts/test-electron.sh",
      );
    }
    if (!DATA_DIR) {
      throw new Error(
        "E2E_DATA_DIR is not set; run tests/e2e/scripts/test-electron.sh",
      );
    }

    // Launch the packaged app with the isolated data directory
    electronApp = await electron.launch({
      executablePath: EXECUTABLE,
      args: [],
      env: {
        ...(process.env as Record<string, string>),
        PAPER_VAULT_DATA_DIR: DATA_DIR,
        PAPER_VAULT_LOCAL_DATA_DIR: DATA_DIR,
        NODE_ENV: "production",
      },
    });

    // Wait for the main window
    appPage = await electronApp.firstWindow();
    await appPage.waitForLoadState("domcontentloaded");
  });

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close();
    }
  });

  test("1. Application window opens and shows the UI", async () => {
    // The window should exist and show content
    await expect(appPage).toHaveTitle(/Paper Vault/);

    // Verify core UI elements are present
    await expect(
      appPage
        .locator("nav, aside, [class*='sidebar'], [class*='Sidebar']")
        .first(),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("2. Window is at a reasonable default size", async () => {
    const window = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return null;
      const [w, h] = win.getSize();
      return { width: w, height: h };
    });

    expect(window).not.toBeNull();
    if (window) {
      expect(window.width).toBeGreaterThanOrEqual(800);
      expect(window.height).toBeGreaterThanOrEqual(600);
    }
  });

  test("3. API is accessible (backend started)", async () => {
    // Use the preload-exposed backend URL and token; a relative fetch would
    // resolve against file:// in a packaged build and always fail.
    const response = await appPage.evaluate(async () => {
      const api = (window as any).electronAPI;
      const url = `${api?.apiUrl || "/api"}/config`;
      const headers: Record<string, string> = {};
      if (api?.apiToken) headers["X-Paper-Vault-Token"] = api.apiToken;
      try {
        const res = await fetch(url, { headers });
        return { ok: res.ok, status: res.status };
      } catch {
        return { ok: false, status: 0 };
      }
    });

    expect(response.ok).toBe(true);
  });

  test("4. Seeded paper is visible in the library", async () => {
    await expect(
      appPage.getByText("An Example Paper for End-to-End Testing").first(),
    ).toBeVisible({ timeout: 30_000 });
  });

  test("5. IPC bridge is available (contextBridge)", async () => {
    const api = await appPage.evaluate(() => {
      const bridge = (window as any).electronAPI;
      return bridge ? Object.keys(bridge) : [];
    });

    expect(api.length).toBeGreaterThan(0);
    expect(api).toContain("apiUrl");
  });
});
