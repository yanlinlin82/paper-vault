/**
 * Paper Vault popup: send the paper open in the current tab to the directory
 * the desktop app is browsing.
 *
 * Connection model: the app mints a stable extension token and, when the user
 * stages the extension from the app's "browser extension" dialog, also writes
 * `pairing.json` next to these files.  The token inside is copied into
 * `chrome.storage.local` on first open.  Without a pairing file the user can
 * paste the token from the app (footer "重置连接" opens the field again).
 *
 * Port model: the packaged app prefers the ports in `DEFAULT_PORTS` (dev mode
 * uses 8000); a launch that could not take one of them falls back to a random
 * port, in which case the popup remembers the base URL from the previous run.
 */

const STORE_KEY = "paperVault";
// Keep in sync with `EXTENSION_PORT_CANDIDATES` in electron/main.ts.
const DEFAULT_PORTS = [8000, 47821, 47822, 47823, 47824, 47825];
const PROBE_TIMEOUT_MS = 1200;
const REQUEST_TIMEOUT_MS = 5000;
// Adding a new paper can involve a metadata lookup plus a PDF download.
const ADD_TIMEOUT_MS = 60000;

const el = {
  target: document.getElementById("target"),
  pageTitle: document.getElementById("page-title"),
  pageMeta: document.getElementById("page-meta"),
  connection: document.getElementById("connection"),
  connectionText: document.getElementById("connection-text"),
  pairingField: document.getElementById("pairing-field"),
  pairingToken: document.getElementById("pairing-token"),
  pairingSave: document.getElementById("pairing-save"),
  label: document.getElementById("label"),
  downloadPdf: document.getElementById("download-pdf"),
  send: document.getElementById("send"),
  merge: document.getElementById("merge"),
  mergeText: document.getElementById("merge-text"),
  mergeYes: document.getElementById("merge-yes"),
  mergeNo: document.getElementById("merge-no"),
  mergeCancel: document.getElementById("merge-cancel"),
  result: document.getElementById("result"),
  forget: document.getElementById("forget"),
};

/** Current tab metadata and connection state. */
const state = {
  page: null,
  config: {},
  base: null,
  targetLabel: "",
  /** Set once `/api/extension/state` answers 200 for this connection. */
  paired: false,
  busy: false,
};

// ── storage ──────────────────────────────────────────────────────

async function loadConfig() {
  const stored = await chrome.storage.local.get(STORE_KEY);
  const config = stored[STORE_KEY] || {};
  if (config.token) return config;

  // pairing.json is written by the app when it stages the extension.
  try {
    const response = await fetch(chrome.runtime.getURL("pairing.json"));
    if (response.ok) {
      const pairing = await response.json();
      if (pairing && pairing.token) {
        const merged = {
          token: pairing.token,
          base: pairing.api_url || "",
          ports: Array.isArray(pairing.ports) ? pairing.ports : [],
        };
        await saveConfig(merged);
        return merged;
      }
    }
  } catch {
    // No pairing file: the user pastes the token manually.
  }
  return config;
}

async function saveConfig(config) {
  state.config = { ...state.config, ...config };
  await chrome.storage.local.set({ [STORE_KEY]: state.config });
}

// ── HTTP ─────────────────────────────────────────────────────────

async function fetchJson(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function candidateBases(config) {
  const bases = [];
  const push = (base) => {
    if (base && !bases.includes(base)) bases.push(base);
  };
  push(config.base);
  for (const port of [...(config.ports || []), ...DEFAULT_PORTS]) {
    push(`http://127.0.0.1:${port}`);
  }
  return bases;
}

/** Find the running app's backend; returns the base URL or null. */
async function discover(config) {
  for (const base of candidateBases(config)) {
    try {
      const { ok, body } = await fetchJson(
        `${base}/api/extension/ping`,
        {},
        PROBE_TIMEOUT_MS,
      );
      if (ok && body && body.app === "paper-vault") {
        await saveConfig({ base });
        return base;
      }
    } catch {
      // Port not answering: try the next candidate.
    }
  }
  return null;
}

async function apiFetch(path, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const headers = { ...(options.headers || {}) };
  if (state.config.token) headers["X-Paper-Vault-Token"] = state.config.token;
  if (options.body) headers["Content-Type"] = "application/json";
  return fetchJson(
    `${state.base}${path}`,
    { ...options, headers },
    timeoutMs,
  );
}

// ── page metadata ────────────────────────────────────────────────

/**
 * Read the citation meta tags a publisher page carries.
 *
 * Runs inside the tab (activeTab grants access after the toolbar click), so it
 * works on sites that block the backend's own HTTP fetches, and it costs no
 * `<all_urls>` permission.
 */
function readPageMetadata() {
  const meta = (name) => {
    const el =
      document.querySelector(`meta[name="${name}" i]`) ||
      document.querySelector(`meta[property="${name}" i]`);
    const value = el ? (el.getAttribute("content") || "").trim() : "";
    return value;
  };

  const authors = [];
  document
    .querySelectorAll('meta[name="citation_author" i]')
    .forEach((node) => {
      const value = (node.getAttribute("content") || "").trim();
      if (value) authors.push(value);
    });

  const date =
    meta("citation_publication_date") ||
    meta("citation_date") ||
    meta("prism.publicationdate") ||
    "";

  return {
    url: location.href,
    title:
      meta("citation_title") ||
      meta("dc.title") ||
      meta("og:title") ||
      document.title ||
      "",
    doi: meta("citation_doi") || meta("dc.identifier.doi") || meta("prism.doi"),
    pmid: meta("citation_pmid"),
    journal: meta("citation_journal_title") || meta("prism.publicationname"),
    year: date.slice(0, 4),
    abstract: meta("citation_abstract") || meta("dc.description"),
    authors,
  };
}

async function readPage(tab) {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readPageMetadata,
    });
    if (injection && injection.result) return injection.result;
  } catch {
    // Restricted pages (chrome://, the Web Store, PDF viewer) reject
    // injection; fall back to what the tab itself reports.
  }
  return { url: tab.url || "", title: tab.title || "" };
}

// ── rendering ────────────────────────────────────────────────────

function showResult(message, kind = "") {
  el.result.hidden = false;
  el.result.className = `result ${kind}`.trim();
  el.result.textContent = message;
}

function setTarget(text) {
  el.target.textContent = text;
}

function showConnection(text, { pairing = false } = {}) {
  el.connection.hidden = !text && !pairing;
  el.connectionText.hidden = !text;
  el.connectionText.textContent = text || "";
  el.pairingField.hidden = !pairing;
  el.pairingSave.hidden = !pairing;
}

function renderPage() {
  const page = state.page || {};
  el.pageTitle.textContent = page.title || page.url || "（无法读取页面标题）";
  const bits = [];
  if (page.doi) bits.push(`DOI ${page.doi}`);
  else if (page.pmid) bits.push(`PMID ${page.pmid}`);
  if (page.journal) bits.push(page.journal);
  if (page.year) bits.push(page.year);
  el.pageMeta.textContent = bits.join(" · ") || page.url || "";
}

function setBusy(busy) {
  state.busy = busy;
  el.send.disabled = busy || !state.base || !state.paired;
  el.send.textContent = busy ? "发送中…" : "添加到 Paper Vault";
}

/**
 * Show (or clear) the "already in the library — merge?" prompt.
 *
 * `body` is the `needs_merge` answer from `/api/extension/add`: the entry is
 * already stored, and the page holds fields the record lacks.  Nothing has
 * been written yet — the answer is the user's.
 */
function showMerge(body) {
  if (!body) {
    el.merge.hidden = true;
    el.mergeText.textContent = "";
    return;
  }
  const names = (body.changes || [])
    .map((change) => change.label || change.field)
    .join("、");
  el.mergeText.textContent =
    `「${body.title}」已在库中，本页可补充：${names}。` +
    "合并只填空缺字段并更新过期的标识符，已填内容保持不动。";
  el.merge.hidden = false;
}

/** Render the outcome of one `/api/extension/add` answer. */
function describeOutcome(body) {
  const where = body.label ? `「${body.label}」` : "库";
  const prefix = body.status === "exists" ? "已在" : "已添加到";
  const notes = [];
  const merged = body.merged || [];
  if (merged.length) {
    notes.push(`已补充${merged.map((entry) => entry.label).join("、")}`);
  }
  if (body.pdf) notes.push("PDF 已下载");
  else if (body.pdf_skipped === "no-doi") notes.push("未下载 PDF：该条目没有 DOI");
  else if (body.pdf_skipped === "failed") notes.push("PDF 下载未成功");
  const tail = notes.length ? `，${notes.join("，")}` : "";
  const skipped = body.skipped_label
    ? ` 目录「${body.skipped_label}」不存在，已留作未分类。`
    : "";
  return `${prefix}${where}：${body.title}${tail}。${skipped}`;
}

// ── flows ────────────────────────────────────────────────────────

async function connect() {
  state.base = await discover(state.config);
  if (!state.base) {
    setTarget("未连接");
    showConnection(
      "没有找到正在运行的 Paper Vault。请先启动桌面应用，然后点“重置连接”。",
    );
    setBusy(false);
    return;
  }
  // No token is fine against a standalone backend, which trusts loopback
  // callers; a token-protected launch answers 401 and asks for pairing below.
  const { ok, status, body } = await apiFetch("/api/extension/state");
  if (status === 401) {
    state.paired = false;
    setTarget(state.config.token ? "配对失效" : "待配对");
    showConnection(
      state.config.token
        ? "配对令牌无效或已更换。请在应用的「浏览器插件」对话框中复制新的令牌。"
        : "已找到 Paper Vault，但还没有配对令牌。请在应用的「浏览器插件」对话框中复制令牌。",
      { pairing: true },
    );
    setBusy(false);
    return;
  }
  if (!ok) {
    state.paired = false;
    setTarget("连接异常");
    showConnection((body && body.error) || `Paper Vault 返回 HTTP ${status}。`);
    setBusy(false);
    return;
  }
  state.paired = true;
  state.targetLabel = (body && body.label) || "";
  setTarget(state.targetLabel ? `目录：${state.targetLabel}` : "目录：全部论文");
  showConnection(
    body && body.renderer_connected === false
      ? "应用窗口当前未响应，添加仍会直接写入磁盘。"
      : "",
  );
  setBusy(false);
}

async function send(merge = null) {
  if (state.busy || !state.base) return;

  const page = state.page || {};
  const url = page.url || "";
  const hasIdentifier = Boolean(page.doi || page.pmid);
  if (!hasIdentifier && !/^https?:/i.test(url)) {
    // Browser-internal pages (chrome://, the Web Store, PDF viewer) have no
    // metadata to send.
    showResult("这个页面不是可添加的网页（浏览器内置页面没有文献信息）。", "error");
    return;
  }

  setBusy(true);
  el.result.hidden = true;
  showMerge(null);
  const payload = {
    ...page,
    download_pdf: el.downloadPdf.checked,
    // `null` asks the backend whether merging is needed; true/false answers it.
    merge,
  };
  const override = el.label.value.trim();
  if (override) payload.label = override;

  try {
    const { ok, status, body } = await apiFetch(
      "/api/extension/add",
      { method: "POST", body: JSON.stringify(payload) },
      ADD_TIMEOUT_MS,
    );
    if (!ok) {
      showResult(
        (body && body.error) || `添加失败（HTTP ${status}）。`,
        "error",
      );
      return;
    }
    if (body && body.needs_merge) {
      // The paper is already stored and holds less than the page does: the
      // write waits for the user's answer below.
      showMerge(body);
      return;
    }
    showResult(describeOutcome(body), "ok");
  } catch (error) {
    showResult(`请求失败：${error.message || error}`, "error");
  } finally {
    setBusy(false);
  }
}

// ── bootstrap ────────────────────────────────────────────────────

/** Reload configuration and the active tab, then reconnect. */
async function refresh() {
  state.config = await loadConfig();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.page = tab ? await readPage(tab) : null;
  renderPage();
  setBusy(false);
  await connect();
}

// The click handler must not pass its event as the merge answer.
el.send.addEventListener("click", () => void send());
el.mergeYes.addEventListener("click", () => void send(true));
el.mergeNo.addEventListener("click", () => void send(false));
el.mergeCancel.addEventListener("click", () => {
  showMerge(null);
  showResult("已在库中，未做任何改动。");
});
async function savePairingToken() {
  const token = el.pairingToken.value.trim();
  if (!token) return;
  await saveConfig({ token });
  el.pairingToken.value = "";
  setBusy(false);
  await connect();
}
el.pairingSave.addEventListener("click", savePairingToken);
// Pasting the token and pressing Enter is the natural gesture; without this
// the token was silently discarded.
el.pairingToken.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void savePairingToken();
  }
});
el.forget.addEventListener("click", async () => {
  await chrome.storage.local.remove(STORE_KEY);
  state.config = {};
  state.base = null;
  await refresh();
});

refresh();
