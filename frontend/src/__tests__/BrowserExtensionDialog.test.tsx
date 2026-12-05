import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../api", () => ({
  fetchExtensionState: vi.fn(),
}));

vi.mock("../clipboard", () => ({
  copyText: vi.fn(),
}));

import BrowserExtensionDialog from "../components/BrowserExtensionDialog";
import { fetchExtensionState } from "../api";
import { copyText } from "../clipboard";

const mockFetchExtensionState = vi.mocked(fetchExtensionState);
const mockCopyText = vi.mocked(copyText);

const EXTENSION_INFO = {
  token: "extension-token",
  apiUrl: "http://127.0.0.1:47821",
  installDir: "/home/user/.local/share/paper-vault/chrome-extension",
  installed: false,
  ports: [47821, 47822],
};

// The shared setup defines `electronAPI` as a non-configurable property, so the
// bridge is replaced by assignment rather than `defineProperty`.
function installBridge(overrides: Record<string, unknown> = {}) {
  (window as unknown as Record<string, unknown>).electronAPI = {
    platform: "linux",
    isElectron: true,
    apiUrl: "/api",
    scaleFactor: 1,
    showItemInFolder: vi.fn(),
    getExtensionInfo: vi.fn().mockResolvedValue(EXTENSION_INFO),
    installExtension: vi.fn().mockResolvedValue({
      ok: true,
      path: EXTENSION_INFO.installDir,
    }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCopyText.mockResolvedValue(true);
  mockFetchExtensionState.mockResolvedValue({
    renderer_connected: true,
    view: "library",
    label: "AI/Transformer",
    version: "0.3.0",
  });
});

afterEach(() => {
  // Restore the browser (no bridge) state for the other suites.
  (window as unknown as Record<string, unknown>).electronAPI = undefined;
});

describe("BrowserExtensionDialog", () => {
  it("shows the directory the extension would target", async () => {
    installBridge();

    render(<BrowserExtensionDialog onClose={() => {}} />);

    expect(await screen.findByText("AI/Transformer")).toBeInTheDocument();
    expect(screen.getByText("浏览器插件")).toBeInTheDocument();
  });

  it("falls back to 'all papers' when no directory is selected", async () => {
    installBridge();
    mockFetchExtensionState.mockResolvedValue({
      renderer_connected: true,
      view: "library",
      label: "",
      version: "0.3.0",
    });

    render(<BrowserExtensionDialog onClose={() => {}} />);

    expect(
      await screen.findByText("全部论文（未选择目录）"),
    ).toBeInTheDocument();
  });

  it("writes the extension files and copies their path", async () => {
    const installExtension = vi.fn().mockResolvedValue({
      ok: true,
      path: EXTENSION_INFO.installDir,
    });
    installBridge({ installExtension });

    render(<BrowserExtensionDialog onClose={() => {}} />);
    await userEvent.click(
      await screen.findByRole("button", { name: "安装插件文件" }),
    );

    await waitFor(() => expect(installExtension).toHaveBeenCalledTimes(1));
    expect(mockCopyText).toHaveBeenCalledWith(EXTENSION_INFO.installDir);
    expect(
      await screen.findByText("插件文件已更新，目录已复制到剪贴板。"),
    ).toBeInTheDocument();
  });

  it("reports an install failure instead of pretending it worked", async () => {
    installBridge({
      installExtension: vi
        .fn()
        .mockResolvedValue({ ok: false, path: "", error: "disk full" }),
    });

    render(<BrowserExtensionDialog onClose={() => {}} />);
    await userEvent.click(
      await screen.findByRole("button", { name: "安装插件文件" }),
    );

    expect(await screen.findByText("disk full")).toBeInTheDocument();
  });

  it("offers the pairing token for a manual pairing", async () => {
    installBridge();

    render(<BrowserExtensionDialog onClose={() => {}} />);
    await userEvent.click(
      await screen.findByRole("button", { name: "复制配对令牌" }),
    );

    expect(mockCopyText).toHaveBeenCalledWith(EXTENSION_INFO.token);
  });

  it("tells the user to restart when the running app has an old preload", async () => {
    installBridge({ installExtension: undefined });

    render(<BrowserExtensionDialog onClose={() => {}} />);

    expect(
      await screen.findByText(/当前运行的应用载入的是旧版 preload/),
    ).toBeInTheDocument();
  });

  it("says the backend is unreachable instead of showing an empty directory", async () => {
    installBridge();
    mockFetchExtensionState.mockRejectedValue(new Error("Failed to fetch"));

    render(<BrowserExtensionDialog onClose={() => {}} />);

    expect(
      await screen.findByText("无法读取（后端未连接）"),
    ).toBeInTheDocument();
  });

  it("explains that writing files needs the Electron bridge", async () => {
    (window as unknown as Record<string, unknown>).electronAPI = undefined;

    render(<BrowserExtensionDialog onClose={() => {}} />);

    expect(
      await screen.findByText(/当前界面运行在普通浏览器中/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "安装插件文件" }),
    ).not.toBeInTheDocument();
  });
});
