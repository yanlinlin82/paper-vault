import {
  useState,
  useEffect,
  useRef,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
} from "react";
import { renderMarkdown } from "../markdown";
import type { Paper } from "../types";
import {
  fetchAiConfig,
  fetchAiData,
  interpretPaper,
  chatAboutPaper,
  saveAiChat,
} from "../api";

function md(text: string): { __html: string } {
  return { __html: renderMarkdown(text) };
}

function MdBlock({ text }: { text: string }) {
  return <div className="ai-md" dangerouslySetInnerHTML={md(text)} />;
}

interface Props {
  paper: Paper;
}

/* ── Interpret & chat tab ───────────────────────────────────── */

interface AiMessage {
  role: "user" | "assistant";
  content: string;
  ts?: string; // ISO timestamp of the message
  mode?: string;
  suggestions?: string[];
  warning?: string;
  images?: { mime: string; data: string }[]; // base64 screenshots attached by the user
}

interface PersistedChat {
  messages?: AiMessage[];
  strict?: boolean;
}

const INTENTS = [
  { id: "free", label: "自由提问" },
  { id: "figure", label: "解读图表" },
  { id: "table", label: "解读表格" },
  { id: "rewrite", label: "风格化改写" },
  { id: "verify", label: "事实校验" },
] as const;

const DETAILS = [
  { id: "brief", label: "简洁" },
  { id: "standard", label: "标准" },
  { id: "detailed", label: "详细" },
] as const;

// Rail tooltip: preview length of a question before truncation.
const RAIL_TIP_MAX_CHARS = 50;

// Image formats accepted by the DeepSeek model (deepseek-flash).
const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
// DeepSeek vision API per-image limit (base64 / URL): 32 MiB.
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

interface AttachedImage {
  mime: string;
  data: string; // base64 payload without the data: URL prefix
  name: string;
}

function imageSrc(img: { mime: string; data: string }): string {
  return `data:${img.mime};base64,${img.data}`;
}

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTs(ts?: string): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function InterpretChatTab({
  paper,
  persistedData,
}: {
  paper: Paper;
  persistedData: Record<string, unknown>;
}) {
  // State starts empty; populated from persisted data once it arrives for the
  // current paper (the tab is remounted per paper via key={paper.key}).
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  // Strict mode is on by default: answers must stay within the paper content.
  const [strict, setStrict] = useState<boolean>(true);
  const [detail, setDetail] = useState<string>("standard");
  const [interpretLoading, setInterpretLoading] = useState(false);

  const [question, setQuestion] = useState("");
  const [intent, setIntent] = useState<string>("free");
  const [attachedText, setAttachedText] = useState("");
  const [styleExamples, setStyleExamples] = useState("");
  const [constraints, setConstraints] = useState("");
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [chatLoading, setChatLoading] = useState(false);
  const [error, setError] = useState("");

  const chatEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const msgRefs = useRef<(HTMLDivElement | null)[]>([]);
  const initializedRef = useRef(false);
  const [activeMsg, setActiveMsg] = useState<number>(-1);
  const [railHover, setRailHover] = useState<number | null>(null);

  // First load: populate from persisted data once it arrives.
  useEffect(() => {
    if (initializedRef.current) return;
    const chat = persistedData.chat as PersistedChat | undefined;
    if (chat?.messages) {
      setMessages(chat.messages);
      setStrict(chat.strict ?? true);
      initializedRef.current = true;
    }
  }, [persistedData]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, interpretLoading, chatLoading]);

  const persist = (msgs: AiMessage[], strictFlag: boolean) => {
    saveAiChat({
      key: paper.key,
      messages: msgs.map((m) => ({
        role: m.role,
        content: m.content,
        ts: m.ts,
      })),
      strict: strictFlag,
    }).catch((e: unknown) => console.error("Failed to save AI chat", e));
  };

  const handleInterpret = async () => {
    setInterpretLoading(true);
    setError("");
    try {
      const data = await interpretPaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
        detail,
      });
      const msgs: AiMessage[] = [
        ...messages,
        { role: "user", content: "请解读这篇论文", ts: new Date().toISOString() },
        {
          role: "assistant",
          content: data.interpretation,
          suggestions: data.suggestions,
          ts: new Date().toISOString(),
        },
      ];
      setMessages(msgs);
      persist(msgs, strict);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Interpretation failed");
    } finally {
      setInterpretLoading(false);
    }
  };

  const sendQuestion = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    const images = attachedImages;
    if ((!q && images.length === 0) || chatLoading) return;
    const baseMessages = messagesRef.current;
    setQuestion("");
    setAttachedImages([]);
    setError("");
    const userMsg: AiMessage = {
      role: "user",
      content: q,
      mode: intent,
      ts: new Date().toISOString(),
      images: images.length > 0 ? images : undefined,
    };
    const withUser = [...baseMessages, userMsg];
    messagesRef.current = withUser;
    setMessages(withUser);
    setChatLoading(true);
    try {
      const history = baseMessages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const data = await chatAboutPaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
        history,
        question: q,
        mode: intent,
        strict,
        images: images.length > 0 ? images : undefined,
        attachedText:
          intent === "figure" || intent === "table"
            ? attachedText
            : undefined,
        styleExamples:
          intent === "rewrite"
            ? styleExamples
                .split(/\s*---\s*/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        constraints: intent === "rewrite" ? constraints : undefined,
      });
      const assistantMsg: AiMessage = {
        role: "assistant",
        content: data.answer,
        warning: data.warning || undefined,
        ts: new Date().toISOString(),
      };
      const msgs = [...messagesRef.current, assistantMsg];
      messagesRef.current = msgs;
      setMessages(msgs);
      persist(msgs, strict);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Request failed");
      // Put the draft and its images back so a failed request loses nothing.
      const reverted = messagesRef.current.filter((m) => m !== userMsg);
      messagesRef.current = reverted;
      setMessages(reverted);
      setQuestion(rawQuestion);
      setAttachedImages(images);
    } finally {
      setChatLoading(false);
      setAttachedText("");
      setStyleExamples("");
      setConstraints("");
      setIntent("free");
    }
  };

  const handleSendQuestion = (e: FormEvent) => {
    e.preventDefault();
    sendQuestion(question);
  };

  const addImageFile = (file: File) => {
    if (!IMAGE_MIMES.includes(file.type)) {
      setError("仅支持 PNG / JPEG / GIF / WebP 图片");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError("图片过大(单张不超过 32 MiB)");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const comma = result.indexOf(",");
      const data = comma >= 0 ? result.slice(comma + 1) : result;
      setAttachedImages((prev) => [
        ...prev,
        { mime: file.type, data, name: file.name || "粘贴图片" },
      ]);
    };
    reader.readAsDataURL(file);
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLFormElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = Array.from(items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null);
    if (files.length > 0) {
      e.preventDefault();
      files.forEach(addImageFile);
    }
  };

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    files.forEach(addImageFile);
    e.target.value = "";
  };

  // Track which user question is currently near the top of the visible area,
  // to highlight the matching rail line.
  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const top = container.getBoundingClientRect().top + 12;
    let active = -1;
    messages.forEach((m, i) => {
      if (m.role !== "user") return;
      const el = msgRefs.current[i];
      if (el && el.getBoundingClientRect().top <= top) active = i;
    });
    setActiveMsg(active);
  };

  const jumpToMessage = (target: AiMessage) => {
    const idx = messages.indexOf(target);
    msgRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const exportConversation = (format: "md" | "html") => {
    if (messages.length === 0) return;
    const title = paper.title || paper.key;
    const header =
      `# AI 论文解读会话\n\n` +
      `- 论文: ${title}\n` +
      `- 日期: ${new Date().toLocaleString()}\n` +
      `- 严格模式: ${strict ? "开" : "关"}\n\n`;
    const body = messages
      .map((m) => {
        const role = m.role === "user" ? "用户" : "AI";
        const tsText = m.ts ? formatTs(m.ts) : "";
        const label = tsText ? `**${role}** (${tsText})` : `**${role}**`;
        let text = `${label}\n\n${m.content}`;
        if (m.warning) text += `\n\n> 校验提示: ${m.warning}`;
        return text;
      })
      .join("\n\n---\n\n");
    const mdContent = header + body + "\n";
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === "md") {
      downloadBlob(mdContent, `${paper.key}-ai-${stamp}.md`, "text/markdown");
      return;
    }
    const htmlBody = messages
      .map((m) => {
        const role = m.role === "user" ? "用户" : "AI";
        const tsText = m.ts ? escapeHtml(formatTs(m.ts)) : "";
        const extra = m.warning
          ? `<p style="color:#c0392b">校验提示: ${escapeHtml(m.warning)}</p>`
          : "";
        return (
          `<div style="margin:16px 0">` +
          `<div style="font-size:12px;font-weight:600;color:#888;margin-bottom:4px">${role}${tsText ? ` · ${tsText}` : ""}</div>` +
          `<div style="padding:10px 14px;border-left:3px solid #4a9eff;background:#f7f8fa;border-radius:0 8px 8px 0;line-height:1.7">` +
          md(m.content).__html +
          extra +
          `</div></div>`
        );
      })
      .join("");
    const html =
      `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">` +
      `<title>${escapeHtml(title)} - AI 解读</title></head>` +
      `<body style="font-family:system-ui,-apple-system,sans-serif;max-width:860px;margin:0 auto;padding:24px;color:#222">` +
      `<h1>${escapeHtml(title)}</h1>` +
      `<p style="color:#888;font-size:13px">${escapeHtml(
        new Date().toLocaleString(),
      )} · 严格模式:${strict ? "开" : "关"}</p>` +
      htmlBody +
      `<p style="color:#aaa;font-size:12px;margin-top:32px">AI 生成内容,仅供阅读参考,关键论断请核对原文。</p>` +
      `</body></html>`;
    downloadBlob(html, `${paper.key}-ai-${stamp}.html`, "text/html");
  };

  const handleClear = () => {
    if (messages.length === 0) return;
    if (!window.confirm("清空当前论文的 AI 会话?建议先导出存档。")) return;
    setMessages([]);
    // Keep the user's strict preference; clearing a chat is not a settings reset.
    persist([], strict);
  };

  const hasMessages = messages.length > 0;
  const pending = interpretLoading || chatLoading;
  // User questions in order, with their original message index (for rail
  // positioning and scroll-targeting).
  const userMsgs = messages
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.role === "user");

  return (
    <div className="ai-panel-section">
      <div className="ai-panel-toolbar">
        <h3 className="ai-chat-title">AI 论文解读</h3>
        <div className="ai-panel-toolbar-actions">
          <button
            className="btn btn-secondary"
            onClick={handleInterpret}
            disabled={interpretLoading}
          >
            {interpretLoading
              ? "生成中..."
              : hasMessages
                ? "重新解读"
                : "生成结构化解读"}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => exportConversation("md")}
            disabled={!hasMessages}
          >
            导出 MD
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => exportConversation("html")}
            disabled={!hasMessages}
          >
            导出 HTML
          </button>
          <button
            className="btn btn-secondary"
            onClick={handleClear}
            disabled={!hasMessages}
          >
            清空
          </button>
        </div>
      </div>

      {!hasMessages && !interpretLoading && (
        <div className="ai-welcome">
          <p className="ai-panel-desc">
            基于论文全文(PDF)生成结构化解读,支持多轮追问、图表/表格解读、风格化改写、事实校验,以及粘贴截图作为图片上下文。会话自动保存,可导出。
          </p>
          <div className="ai-welcome-row">
            <span className="ai-panel-desc">粒度:</span>
            <select
              className="ai-intent-select"
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
            >
              {DETAILS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {hasMessages && (
        <div className="ai-chat-area">
          <div
            className="ai-chat-messages"
            ref={scrollRef}
            onScroll={handleScroll}
          >
            {messages.map((msg, i) => (
              <div
                key={i}
                ref={(el) => {
                  msgRefs.current[i] = el;
                }}
                className={`ai-chat-msg ai-chat-msg--${msg.role}`}
              >
                <div className="ai-chat-msg-label">
                  {msg.role === "user" ? "You" : "AI"}
                  {msg.ts && (
                    <span className="ai-chat-msg-ts">{formatTs(msg.ts)}</span>
                  )}
                </div>
                <div className="ai-chat-msg-content">
                  {msg.images && msg.images.length > 0 && (
                    <div className="ai-chat-msg-images">
                      {msg.images.map((img, j) => (
                        <img key={j} src={imageSrc(img)} alt="附件图片" />
                      ))}
                    </div>
                  )}
                  {msg.content && <MdBlock text={msg.content} />}
                </div>
                {msg.suggestions && msg.suggestions.length > 0 && (
                  <div className="ai-chat-suggestions">
                    {msg.suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="ai-chat-suggestion-chip"
                        onClick={() => sendQuestion(s)}
                        disabled={chatLoading}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
                {msg.warning && (
                  <div className="ai-chat-warning">{msg.warning}</div>
                )}
              </div>
            ))}
            {pending && (
              <div className="ai-chat-msg ai-chat-msg--assistant">
                <div className="ai-chat-msg-label">AI</div>
                <div className="ai-chat-msg-content ai-chat-msg-content--pending">
                  <span className="spinner" /> 思考中...
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
          {userMsgs.length >= 2 && (
            <div className="ai-chat-rail">
              {userMsgs.map(({ m, i }, r) => {
                // Evenly distributed, but with a maximum gap so that a few
                // questions cluster near the top instead of stretching across
                // the whole rail height.
                const spacing = Math.min(100 / userMsgs.length, 8);
                return (
                  <div
                    key={i}
                    className="ai-chat-rail-line-wrap"
                    style={{ top: `${r * spacing}%`, height: `${spacing}%` }}
                    onMouseEnter={() => setRailHover(i)}
                    onMouseLeave={() => setRailHover(null)}
                    onClick={() => jumpToMessage(m)}
                  >
                    <div
                      className={`ai-chat-rail-line${activeMsg === i ? " ai-chat-rail-line--active" : ""}`}
                    />
                    {railHover === i && (
                      <div className="ai-chat-rail-tip">
                        {m.content.length > RAIL_TIP_MAX_CHARS
                          ? m.content.slice(0, RAIL_TIP_MAX_CHARS) + "…"
                          : m.content}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {error && <div className="ai-panel-error">{error}</div>}

      <div className="ai-composer">
        <div className="ai-intent-row">
          <select
            className="ai-intent-select"
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
          >
            {INTENTS.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
          <label className="ai-strict-toggle">
            <input
              type="checkbox"
              checked={strict}
              onChange={(e) => {
                const v = e.target.checked;
                setStrict(v);
                persist(messages, v);
              }}
            />
            严格模式(仅依据原文回答)
          </label>
        </div>

        {(intent === "figure" || intent === "table") && (
          <textarea
            className="ai-attach-text"
            placeholder={
              intent === "figure"
                ? "粘贴图例/图表说明文字(可选)"
                : "粘贴表格文字(可选)"
            }
            value={attachedText}
            onChange={(e) => setAttachedText(e.target.value)}
            rows={3}
          />
        )}

        {intent === "rewrite" && (
          <>
            <textarea
              className="ai-attach-text"
              placeholder="风格样例(可粘贴 1-2 段,用 --- 分隔)"
              value={styleExamples}
              onChange={(e) => setStyleExamples(e.target.value)}
              rows={3}
            />
            <input
              className="ai-chat-input"
              placeholder="约束(如:缩减到 1/3、去掉科普比喻、按第一人称)"
              value={constraints}
              onChange={(e) => setConstraints(e.target.value)}
            />
          </>
        )}

        {attachedImages.length > 0 && (
          <div className="ai-chat-attachments">
            {attachedImages.map((img, i) => (
              <div key={i} className="ai-chat-attachment">
                <img src={imageSrc(img)} alt={img.name} />
                <button
                  type="button"
                  className="ai-chat-attachment-remove"
                  title="移除图片"
                  onClick={() =>
                    setAttachedImages((prev) => prev.filter((_, j) => j !== i))
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <form
          className="ai-chat-input-row"
          onSubmit={handleSendQuestion}
          onPaste={handleComposerPaste}
        >
          <button
            type="button"
            className="btn btn-secondary ai-chat-image-btn"
            title="粘贴截图(Ctrl+V)或选择图片"
            onClick={() => fileInputRef.current?.click()}
            disabled={chatLoading}
          >
            图片
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={handleFilePick}
          />
          <input
            className="ai-chat-input"
            type="text"
            placeholder="输入问题,或直接粘贴截图作为上下文..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={chatLoading}
          />
          <button
            className="btn btn-primary"
            type="submit"
            disabled={chatLoading || (!question.trim() && attachedImages.length === 0)}
          >
            {chatLoading && <span className="spinner" />}
            {chatLoading ? "发送中..." : "发送"}
          </button>
        </form>
      </div>

      {hasMessages && (
        <p className="ai-panel-muted ai-panel-footer-note">
          AI 生成内容,仅供阅读参考,关键论断请核对原文。
        </p>
      )}
    </div>
  );
}

/* ── Main AiPanel ────────────────────────────────────────────── */

export default function AiPanel({ paper }: Props) {
  const [config, setConfig] = useState<{
    configured: boolean;
    source: string | null;
    error?: string;
  } | null>(null);

  const [persistedData, setPersistedData] = useState<Record<string, unknown>>(
    {},
  );

  useEffect(() => {
    fetchAiConfig()
      .then(setConfig)
      .catch(() => setConfig({ configured: false, source: null }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPersistedData({});
    fetchAiData(paper.key)
      .then((data) => {
        if (!cancelled) setPersistedData(data);
      })
      .catch(() => {
        if (!cancelled) setPersistedData({});
      });
    return () => {
      cancelled = true;
    };
  }, [paper.key]);

  if (config === null) {
    return (
      <div className="ai-panel-section">
        <p className="ai-panel-muted">Checking AI configuration...</p>
      </div>
    );
  }

  if (!config.configured) {
    return (
      <div className="ai-panel-section">
        <div className="ai-panel-warning">
          <strong>DeepSeek API not configured.</strong>
          {config.error && <div className="ai-panel-error">{config.error}</div>}
          <p>
            Create <code>config.json</code> (project root) with:
          </p>
          <pre className="ai-panel-code">
            {JSON.stringify(
              { deepseek: { api_key: "sk-your-key-here" } },
              null,
              2,
            )}
          </pre>
          <p>
            Or use <code>api_key_command</code> (e.g.,{" "}
            <code>pass show api/deepseek</code>). Note: command-based keys only
            work in Electron mode, not Docker.
          </p>
        </div>
      </div>
    );
  }

  return (
    <InterpretChatTab
      key={paper.key}
      paper={paper}
      persistedData={persistedData}
    />
  );
}
