import { test, expect, _electron as electron } from "@playwright/test";
import type { ElectronApplication, Page } from "playwright";
import fs from "fs";
import os from "os";
import path from "path";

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

interface AgentInstance {
  api_url: string;
  api_token?: string;
}

let runtimeDir = "";
let instanceFile = "";
let instance!: AgentInstance;
let paperKey = "";
let paperTitle = "";

test.describe("Paper Vault Electron App", () => {
  // Shared app instance — tests run in serial order
  let electronApp: ElectronApplication;
  let appPage: Page;

  async function waitForInstance(timeoutMs = 30_000): Promise<AgentInstance> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        return JSON.parse(
          fs.readFileSync(instanceFile, "utf-8"),
        ) as AgentInstance;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw new Error(`instance.json was not written at ${instanceFile}`);
  }

  async function api(method: string, apiPath: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (instance.api_token) {
      headers["X-Paper-Vault-Token"] = instance.api_token;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch(`${instance.api_url}${apiPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${apiPath} -> ${response.status}: ${text}`);
    }
    return text ? JSON.parse(text) : null;
  }

  async function uiCommand(
    type: string,
    args: Record<string, unknown> = {},
    waitMs = 15_000,
  ) {
    return api("POST", "/api/ui/commands", {
      type,
      args,
      wait_ms: waitMs,
    });
  }

  async function waitForState(
    predicate: (state: any) => boolean,
    timeoutMs = 15_000,
  ) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const state = await api("GET", "/api/ui/state");
      if (predicate(state)) return state;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("UI state condition was not met");
  }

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
    runtimeDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "paper-vault-e2e-runtime-"),
    );
    instanceFile = path.join(runtimeDir, "paper-vault", "instance.json");

    electronApp = await electron.launch({
      executablePath: EXECUTABLE,
      args: [],
      env: {
        ...(process.env as Record<string, string>),
        PAPER_VAULT_DATA_DIR: DATA_DIR,
        PAPER_VAULT_LOCAL_DATA_DIR: DATA_DIR,
        XDG_RUNTIME_DIR: runtimeDir,
        NODE_ENV: "production",
      },
    });

    // Wait for the main window
    appPage = await electronApp.firstWindow();
    await appPage.waitForLoadState("domcontentloaded");

    instance = await waitForInstance();
    const papers = await api("GET", "/api/papers?limit=5");
    const paper = papers?.items?.[0];
    if (!paper) {
      throw new Error("Seeded paper was not found");
    }
    paperKey = paper.key;
    paperTitle = paper.title || paperKey;
  });

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close();
    }
    if (runtimeDir) {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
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

  test("6. renderer is connected to the UI channel", async () => {
    const state = await waitForState((s) => s.renderer_connected === true);
    expect(state.renderer_connected).toBe(true);
  });

  test("7. an agent command opens a paper tab", async () => {
    const command = await uiCommand("open_paper", {
      key: paperKey,
      sidebar_tab: "abstract",
    });
    expect(command.status).toBe("done");

    const state = await waitForState((s) =>
      (s.open_tabs ?? []).some((tab: any) => tab.key === paperKey),
    );
    expect(
      state.open_tabs.some((tab: any) => tab.key === paperKey),
    ).toBe(true);
    await expect(appPage.getByText(paperTitle).first()).toBeVisible({
      timeout: 15_000,
    });
  });

  test("8. an agent command shows a toast", async () => {
    const command = await uiCommand("toast", {
      message: "agent-e2e",
      level: "info",
    });
    expect(command.status).toBe("done");
    await expect(appPage.getByText("agent-e2e")).toBeVisible({
      timeout: 10_000,
    });
  });

  test("9. an agent command navigates views", async () => {
    await uiCommand("navigate", { view: "trash" });
    await waitForState((s) => s.view === "trash");
    await uiCommand("navigate", { view: "library" });
    await waitForState((s) => s.view === "library");
  });

  test("10. an agent screenshot returns PNG data", async () => {
    const command = await uiCommand("capture", {}, 20_000);
    expect(command.status).toBe("done");
    expect(command.result?.mime).toBe("image/png");
    expect(String(command.result?.data_base64 ?? "").startsWith("iVBOR")).toBe(
      true,
    );
  });

  test("11. narrow library view has no horizontal scrollbar", async () => {
    // Navigate explicitly so this test does not depend on the current view.
    await uiCommand("navigate", { view: "library" });
    await waitForState((s) => s.view === "library");

    // Wait for the seeded paper list to render.
    await expect(appPage.getByText(paperTitle).first()).toBeVisible({
      timeout: 30_000,
    });

    const wrapper = appPage.locator(".library-table-wrapper:visible").first();
    await expect(wrapper).toBeVisible({ timeout: 15_000 });

    const originalSize = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return win ? win.getSize() : null;
    });
    expect(originalSize).not.toBeNull();

    try {
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error("No BrowserWindow available");
        win.setSize(900, 700);
      });

      // Wait for the window resize and the wrapper's ResizeObserver-driven
      // column recalculation to settle before measuring.
      await expect
        .poll(
          async () =>
            appPage.evaluate(() => {
              const wrapperEl = document.querySelector(
                ".library-table-wrapper",
              ) as HTMLElement | null;
              const table = wrapperEl?.querySelector(
                ".library-table",
              ) as HTMLTableElement | null;
              if (!wrapperEl || !table) return false;
              const headers = Array.from(table.querySelectorAll("thead th"));
              const cols = Array.from(table.querySelectorAll("colgroup col"));
              const headerWidths = headers.map(
                (header) => header.getBoundingClientRect().width,
              );
              return (
                window.innerWidth <= 950 &&
                wrapperEl.clientWidth > 0 &&
                wrapperEl.scrollWidth <= wrapperEl.clientWidth + 1 &&
                headers.length > 0 &&
                cols.length === headers.length &&
                headerWidths.every((width) => width > 0)
              );
            }),
          { timeout: 15_000 },
        )
        .toBe(true);

      const layout = await wrapper.evaluate((wrapperEl) => {
        const table = wrapperEl.querySelector(
          ".library-table",
        ) as HTMLTableElement | null;
        const headers = table
          ? Array.from(table.querySelectorAll("thead th"))
          : [];
        const cols = table
          ? Array.from(table.querySelectorAll("colgroup col"))
          : [];
        return {
          hasTable: Boolean(table),
          scrollWidth: wrapperEl.scrollWidth,
          clientWidth: wrapperEl.clientWidth,
          headerCount: headers.length,
          colCount: cols.length,
          headerWidths: headers.map(
            (header) => header.getBoundingClientRect().width,
          ),
        };
      });

      expect(layout.hasTable).toBe(true);
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
      expect(layout.headerCount).toBeGreaterThan(0);
      expect(layout.colCount).toBe(layout.headerCount);
      for (const width of layout.headerWidths) {
        expect(width).toBeGreaterThan(0);
      }
    } finally {
      if (originalSize) {
        await electronApp.evaluate(
          ({ BrowserWindow }, [width, height]) => {
            const win = BrowserWindow.getAllWindows()[0];
            if (win) win.setSize(width, height);
          },
          originalSize,
        );
      }
    }
  });
});
