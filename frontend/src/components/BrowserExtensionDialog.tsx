import { useCallback, useEffect, useState } from "react";
import { fetchExtensionState } from "../api";
import { copyText } from "../clipboard";

interface Props {
  onClose: () => void;
}

interface ExtensionInfo {
  token: string;
  apiUrl: string;
  installDir: string;
  installed: boolean;
}

const CHROME_EXTENSIONS_URL = "chrome://extensions";

/**
 * "Browser extension" dialog: stage the bundled Chrome extension and show the
 * user the two clicks Chrome still requires.
 *
 * The extension is installed unpacked, so Chrome's own confirmation
 * (developer mode + "load unpacked") cannot be automated away; the dialog
 * makes the rest one click — it copies the files to a stable directory, writes
 * the pairing token next to them, and puts the path on the clipboard.
 */
export default function BrowserExtensionDialog({ onClose }: Props) {
  const bridge = window.electronAPI;
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [targetLabel, setTargetLabel] = useState<string | null>(null);
  const [backendReachable, setBackendReachable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await fetchExtensionState();
        if (!cancelled) setTargetLabel(state.label);
      } catch {
        // The bridge endpoint is unavailable (backend down, or a renderer
        // served by a stale bundle). Say so instead of silently showing an
        // empty directory.
        if (!cancelled) setBackendReachable(false);
      }
      try {
        const next = await bridge?.getExtensionInfo?.();
        if (!cancelled && next) setInfo(next);
      } catch {
        if (!cancelled) setError("无法读取插件配置。");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const handleInstall = useCallback(async () => {
    if (!bridge?.installExtension) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await bridge.installExtension();
      if (!result.ok) {
        setError(result.error || "插件文件写入失败。");
        return;
      }
      setNotice("插件文件已更新。");
      const next = await bridge.getExtensionInfo?.();
      if (next) setInfo(next);
      await copyText(result.path);
      setNotice("插件文件已更新，目录已复制到剪贴板。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "插件安装失败。");
    } finally {
      setBusy(false);
    }
  }, [bridge]);

  const handleCopy = useCallback(async (text: string, label: string) => {
    const ok = await copyText(text);
    setNotice(ok ? `${label}已复制。` : "复制失败，请手动选择文本。");
  }, []);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog extension-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>浏览器插件</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          <p className="extension-intro">
            在 Chrome 中安装插件后，浏览任意论文页面时点一下插件图标，即可把这篇论文发送到
            Paper Vault 中<strong>当前打开的目录</strong>。
          </p>

          <div className="extension-target">
            <span className="extension-target-label">当前目录</span>
            <span className="extension-target-value">
              {!backendReachable
                ? "无法读取（后端未连接）"
                : targetLabel
                  ? targetLabel
                  : "全部论文（未选择目录）"}
            </span>
          </div>

          {!bridge?.installExtension ? (
            <p className="extension-hint">
              {bridge?.isElectron
                ? // The window has the preload bridge but not this method: the
                  // app is running an older preload. Main-process and preload
                  // code are not hot-reloaded, only the renderer is.
                  "当前运行的应用载入的是旧版 preload，没有安装入口。请停掉后重新 npm start（主进程与 preload 不会热更新）。"
                : "当前界面运行在普通浏览器中，没有 Electron 的 IPC，无法把插件文件写到磁盘。请用 npm start 启动桌面应用，在应用中打开这个对话框（此时安装与配对都可用）。"}
            </p>
          ) : (
            <ol className="extension-steps">
              <li>
                <div className="extension-step-head">
                  <span>把插件文件放到本机</span>
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void handleInstall()}
                  >
                    {busy
                      ? "写入中…"
                      : info?.installed
                        ? "重新写入插件文件"
                        : "安装插件文件"}
                  </button>
                </div>
                <div className="extension-path" title={info?.installDir}>
                  {info?.installDir || "（尚未安装）"}
                </div>
                <div className="extension-step-actions">
                  <button
                    className="btn btn-secondary"
                    disabled={!info?.installDir}
                    onClick={() => {
                      if (info) bridge.showItemInFolder(info.installDir);
                    }}
                  >
                    打开所在文件夹
                  </button>
                  <button
                    className="btn btn-secondary"
                    disabled={!info?.installDir}
                    onClick={() => {
                      if (info) void handleCopy(info.installDir, "目录");
                    }}
                  >
                    复制目录路径
                  </button>
                </div>
              </li>
              <li>
                <div className="extension-step-head">
                  <span>
                    打开 <code>{CHROME_EXTENSIONS_URL}</code>，开启右上角的
                    “开发者模式”，点“加载已解压的扩展程序”，选择上一步的目录
                  </span>
                  <button
                    className="btn btn-secondary"
                    onClick={() =>
                      void handleCopy(CHROME_EXTENSIONS_URL, "扩展页面地址")
                    }
                  >
                    复制扩展页面地址
                  </button>
                </div>
              </li>
              <li>
                <div className="extension-step-head">
                  <span>
                    保持 Paper Vault 运行：在论文页面点插件图标，再点“添加到 Paper
                    Vault”
                  </span>
                </div>
              </li>
            </ol>
          )}

          {info ? (
            <details className="extension-manual">
              <summary>手动配对（插件换了位置或令牌失效时）</summary>
              <p className="extension-hint">
                把下面的令牌粘贴到插件弹窗的“配对令牌”输入框。应用重启后端口可能变化，插件会自动探测。
              </p>
              <div className="extension-path" title={info.apiUrl}>
                {info.apiUrl}
              </div>
              <div className="extension-path" title={info.token}>
                {info.token}
              </div>
              <button
                className="btn btn-secondary"
                onClick={() => void handleCopy(info.token, "配对令牌")}
              >
                复制配对令牌
              </button>
            </details>
          ) : null}

          {error ? <p className="extension-error">{error}</p> : null}
          {notice ? <p className="extension-notice">{notice}</p> : null}
        </div>
        <div className="dialog-actions">
          <button className="btn btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
