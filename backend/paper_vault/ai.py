from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from typing import Literal

from paper_vault.config import load_deepseek_config
from paper_vault.pdf_util import extract_text_from_pdf, find_pdf_file

DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions"
# Non-thinking mode (default): no "thinking" param sent

Role = Literal["system", "user", "assistant"]

DEFAULT_MAX_CONTEXT_CHARS = 8000  # fallback for deepseek.max_context_chars


def _get_config():
    cfg = load_deepseek_config()
    if cfg is None:
        raise RuntimeError(
            "DeepSeek API key is not configured. "
            "Create ~/.config/paper-vault/config.json with "
            "'deepseek.api_key' or 'deepseek.api_key_command'."
        )
    return cfg


# ── Full-text context ────────────────────────────────────────────

# key -> full-text excerpt, keyed by "path::mtime_ns::size" so cache is
# invalidated when the PDF file changes.
_fulltext_cache: dict[str, str] = {}
_FULLTEXT_CACHE_SIZE = 64


def _max_context_chars() -> int:
    """Full-text budget from config, without raising when DeepSeek is unconfigured."""
    cfg = load_deepseek_config()
    if cfg is None:
        return DEFAULT_MAX_CONTEXT_CHARS
    return cfg.max_context_chars


def get_fulltext_for_key(repo, key: str) -> str:
    """Return the paper's PDF full-text excerpt, cached per PDF file.

    Returns "" when the paper has no PDF, extraction fails, or the key is
    invalid. The excerpt is truncated to ``deepseek.max_context_chars`` chars.
    """
    try:
        files_dir = repo.files_dir(key)
    except (ValueError, OSError):
        # InvalidPathError (a ValueError) for a malformed key; OSError when the
        # directory cannot be inspected. Anything else is a programming bug.
        return ""
    try:
        pdf = find_pdf_file(files_dir)
    except OSError:
        return ""
    if pdf is None or not pdf.exists():
        return ""
    try:
        stat = pdf.stat()
    except OSError:
        return ""
    cache_key = f"{pdf}::{stat.st_mtime_ns}::{stat.st_size}"
    cached = _fulltext_cache.get(cache_key)
    if cached is not None:
        return cached
    text = extract_text_from_pdf(pdf, max_chars=_max_context_chars())
    if len(_fulltext_cache) >= _FULLTEXT_CACHE_SIZE:
        _fulltext_cache.clear()
    _fulltext_cache[cache_key] = text
    return text


def _build_paper_context(title: str, abstract: str, content: str) -> str:
    """Assemble the paper context block used in user/system prompts."""
    parts = [f"Title: {title}"]
    if abstract:
        parts.append(f"Abstract: {abstract}")
    if content:
        parts.append(f"Full text (excerpt):\n{content}")
    return "\n\n".join(parts)


#: Image formats accepted by the DeepSeek API (deepseek-flash).
_SUPPORTED_IMAGE_MIMES = frozenset(
    {"image/jpeg", "image/png", "image/gif", "image/webp"}
)


def _build_question_content(question: str, images: list[dict]) -> str | list[dict]:
    """Build the final user-message content for a chat question.

    Without images the content stays a plain string; with images it becomes an
    OpenAI-compatible content-block array (``text`` + ``image_url`` blocks, the
    latter as base64 data URLs). Images are only allowed in user messages.
    """
    if not images:
        return question
    blocks: list[dict] = [{"type": "text", "text": question}]
    for img in images:
        mime = (img.get("mime") or "").strip().lower()
        data = (img.get("data") or "").strip()
        if not data:
            continue
        if mime not in _SUPPORTED_IMAGE_MIMES:
            raise ValueError(f"Unsupported image type: {mime}")
        blocks.append(
            {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}}
        )
    return blocks


def _call_deepseek(
    messages: list[dict],
    *,
    temperature: float = 0.3,
    max_tokens: int = 2048,
) -> str:
    cfg = _get_config()

    body = json.dumps(
        {
            "model": cfg.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        DEEPSEEK_API_URL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {cfg.api_key}",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            result = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (429, 503):
            # Retry transient throttling/unavailability with a short backoff.
            for attempt in range(2):
                time.sleep(2**attempt)
                try:
                    with urllib.request.urlopen(req, timeout=120) as resp:
                        result = json.loads(resp.read().decode("utf-8"))
                    break
                except urllib.error.HTTPError as retry_error:
                    e = retry_error
                    if e.code not in (429, 503):
                        raise
                except (urllib.error.URLError, OSError) as retry_error:
                    raise RuntimeError(
                        f"DeepSeek API request failed: {retry_error}"
                    ) from retry_error
            else:
                detail = ""
                try:
                    detail = e.read().decode("utf-8")
                except Exception:
                    pass  # noqa: BLE001
                raise RuntimeError(
                    f"DeepSeek API error (HTTP {e.code}): {detail}"
                ) from e
        else:
            detail = ""
            try:
                detail = e.read().decode("utf-8")
            except Exception:
                pass  # noqa: BLE001
            raise RuntimeError(f"DeepSeek API error (HTTP {e.code}): {detail}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"DeepSeek API request failed: {e.reason}") from e

    choices = result.get("choices", [])
    if not choices:
        raise RuntimeError("DeepSeek API returned no choices")

    return choices[0]["message"]["content"].strip()


def _extract_json(text: str) -> str | None:
    """Extract a JSON object from text, stripping markdown code fences if needed."""
    # Strip markdown code fences (```json ... ```)
    text = text.strip()
    if text.startswith("```"):
        # Remove opening fence
        first_newline = text.find("\n")
        if first_newline != -1:
            text = text[first_newline + 1 :]
        # Remove closing fence
        closing = text.rfind("```")
        if closing != -1:
            text = text[:closing]
        text = text.strip()

    # Find the first '{' and last '}'
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        return text[start : end + 1]
    return None


# ── Public helpers ────────────────────────────────────────────────


def check_config() -> dict:
    """Return whether DeepSeek is configured (without leaking the key)."""
    try:
        cfg = load_deepseek_config()
        if cfg is None:
            return {"configured": False, "source": None}
        return {"configured": True, "source": cfg.source}
    except Exception as exc:
        return {"configured": False, "source": None, "error": str(exc)}


def confirm_title_match(title_a: str, title_b: str) -> bool:
    """Ask DeepSeek whether two titles refer to the same paper.

    Returns ``True``/``False``. Raises :class:`RuntimeError` when the
    API call fails or the response cannot be parsed, so callers can
    fall back to their own heuristic.
    """
    messages = [
        {
            "role": "system",
            "content": (
                "You are a bibliographic verification assistant. Determine whether "
                "two paper titles refer to the SAME paper. Treat exact matches, "
                "minor punctuation/case differences, and subtitle truncation as a "
                "match. Respond with a single JSON object: "
                '{"match": true} or {"match": false}.'
            ),
        },
        {
            "role": "user",
            "content": f"Title A: {title_a}\n\nTitle B: {title_b}",
        },
    ]

    raw = _call_deepseek(messages, temperature=0.0, max_tokens=64)
    json_str = _extract_json(raw)
    if json_str:
        try:
            return bool(json.loads(json_str).get("match"))
        except (json.JSONDecodeError, TypeError):
            pass
    lowered = raw.lower()
    if "true" in lowered:
        return True
    if "false" in lowered:
        return False
    raise RuntimeError("Could not parse DeepSeek title-match response")


def translate_text(text: str, *, target_lang: str = "Chinese") -> str:
    """Translate arbitrary text to the target language."""
    messages = [
        {
            "role": "system",
            "content": (
                "You are a translation assistant. "
                f"Translate the following text into {target_lang}. "
                f"Respond with ONLY the translated text, no explanations or notes."
            ),
        },
        {
            "role": "user",
            "content": text,
        },
    ]
    return _call_deepseek(messages, temperature=0.1)


def translate_title_abstract(
    title: str,
    abstract: str,
    *,
    target_lang: str = "Chinese",
) -> dict:
    """Translate title and abstract to the target language."""
    messages = [
        {
            "role": "system",
            "content": (
                f"You are a translation assistant. Translate the following paper "
                f"title and abstract into {target_lang}. "
                f"Respond in JSON format with keys 'title' and 'abstract'."
            ),
        },
        {
            "role": "user",
            "content": f"Title: {title}\n\nAbstract: {abstract}",
        },
    ]

    raw = _call_deepseek(messages, temperature=0.1)

    # Try to parse JSON; fall back to wrapping the raw text
    json_str = _extract_json(raw)
    if json_str:
        try:
            data = json.loads(json_str)
            return {
                "title": data.get("title", ""),
                "abstract": data.get("abstract", ""),
            }
        except json.JSONDecodeError:
            pass
    return {"title": "", "abstract": raw}


def summarize_paper(
    title: str,
    abstract: str,
    content: str = "",
) -> str:
    """Generate a structured summary of the paper."""
    system_prompt = (
        "You are a research paper summarizer. Provide a concise, structured "
        "summary of the paper in the following format:\n"
        "1. **Motivation** – why was this work done?\n"
        "2. **Method** – what approach did the authors take?\n"
        "3. **Key Results** – what were the main findings?\n"
        "4. **Conclusion** – what do the authors conclude?\n\n"
        "Keep each section to 2-3 sentences. Respond in plain text."
    )

    user_parts = [f"Title: {title}"]
    if abstract:
        user_parts.append(f"Abstract: {abstract}")
    if content:
        user_parts.append(f"Full text excerpts:\n{content[:6000]}")

    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "\n\n".join(user_parts)},
    ]

    return _call_deepseek(messages, temperature=0.3)


def interpret_paper(
    title: str,
    abstract: str,
    content: str = "",
    *,
    detail: str = "standard",
) -> dict:
    """Generate a structured interpretation of the paper plus follow-up suggestions.

    Returns ``{"interpretation": str, "suggestions": list[str]}``. When the
    model response cannot be parsed as JSON, the raw text is returned as the
    interpretation with a default suggestion list.
    """
    system = _INTERPRET_SYSTEM
    detail_instr = _DETAIL_INSTRUCTIONS.get(detail)
    if detail_instr:
        system = system + "\n" + detail_instr

    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": _build_paper_context(title, abstract, content)},
    ]
    raw = _call_deepseek(messages, temperature=0.3, max_tokens=4096)

    json_str = _extract_json(raw)
    if json_str:
        try:
            data = json.loads(json_str)
            interpretation = (data.get("interpretation") or "").strip()
            if interpretation:
                suggestions = [
                    s.strip()
                    for s in data.get("suggestions") or []
                    if isinstance(s, str) and s.strip()
                ][:6]
                return {"interpretation": interpretation, "suggestions": suggestions}
        except (json.JSONDecodeError, TypeError, AttributeError):
            pass
    return {"interpretation": raw, "suggestions": list(DEFAULT_SUGGESTIONS)}


#: Per-intent system prompts. ``mode`` on the chat request selects one of these.
_MODE_SYSTEM_PROMPTS: dict[str, str] = {
    "free": (
        "You are a research assistant helping the user understand a specific paper. "
        "Answer the user's questions based on the paper content. Be precise and "
        "cite specific details when possible."
    ),
    "figure": (
        "You are a research assistant helping interpret figures of a specific paper. "
        "If figure captions/legends are provided, interpret each figure using them "
        "and explain how the figures build the paper's main argument and relate to "
        "each other. Only use the provided content."
    ),
    "table": (
        "You are a research assistant helping interpret a table of a specific paper. "
        "Interpret the table strictly from the provided table text; never invent "
        "data that is not present. Summarize the evidence and conclusions the table "
        "supports for the paper's argument."
    ),
    "rewrite": (
        "You are a writing assistant helping restyle content about a specific paper "
        "(e.g. a short social-media comment or summary). Match the provided style "
        "reference examples closely and follow the user's constraints on length and "
        "wording (e.g. shorten to a fraction, remove colloquial analogies, use "
        "professional language). Output only the rewritten text."
    ),
    "verify": (
        "You are a fact-checking assistant. Answer strictly from the paper content. "
        "Support claims by quoting exact sentences from the paper. If the paper does "
        "not mention something, state clearly that it is not mentioned. Do not "
        "speculate."
    ),
}

_STRICT_SUFFIX = (
    "\n\nOnly answer based on the provided paper content. If something is not in "
    "the paper, say it is not mentioned rather than guessing."
)

_INTERPRET_SYSTEM = (
    "You are a research paper reading assistant helping a researcher deeply "
    "understand a paper. Respond with a single JSON object with two keys:\n"
    '- "interpretation": the structured interpretation in Markdown with these '
    "sections in order:\n"
    "1. 论文定位 - one sentence: title, venue, field, subject\n"
    "2. 研究背景与动机 - the problem and limitations of existing work\n"
    "3. 方法学框架 - overall pipeline, data, models/algorithms, key details\n"
    "4. 实验设计与结果 - datasets, evaluation metrics, main results\n"
    "5. 创新点与贡献 - bullet points\n"
    "6. 讨论与局限性\n"
    "7. 未来方向\n"
    "8. 总结 - the core conclusion\n"
    "End with one short line inviting follow-up questions.\n"
    '- "suggestions": an array of exactly 4 short follow-up questions the user '
    "might ask next, covering: the paper's main innovation; why a key method was "
    "chosen over alternatives; what evidence the figures/tables provide; and the "
    "main limitations.\n"
    "Answer in the same language as the user's request (usually Chinese). "
    "Use only information from the provided paper content."
)

_DETAIL_INSTRUCTIONS: dict[str, str] = {
    "brief": "Keep the interpretation concise; every section only 1-2 sentences.",
    "standard": "",
    "detailed": (
        "Make the interpretation thorough; expand methods, results, and discussion "
        "with concrete specifics and numbers from the paper."
    ),
}

DEFAULT_SUGGESTIONS = [
    "这篇论文的主要创新点是什么?",
    "为什么采用论文中的方法而不是其他替代方案?",
    "论文中的图表/表格提供了哪些关键证据?",
    "这篇论文的主要局限性是什么?",
]


def chat_about_paper(
    title: str,
    abstract: str,
    history: list[dict[str, str]],
    question: str,
    *,
    content: str = "",
    mode: str = "free",
    strict: bool = False,
    attached_text: str = "",
    images: list[dict] | None = None,
    style_examples: tuple[str, ...] = (),
    constraints: str = "",
) -> dict:
    """Answer a question about the paper, keeping conversation history.

    ``mode`` selects the intent prompt (free / figure / table / rewrite /
    verify); ``strict`` adds an only-from-the-paper constraint. Returns
    ``{"answer": str, "warning": str | None}`` — in verify mode the warning
    lists quoted passages that could not be found in the provided content.
    """
    system = _MODE_SYSTEM_PROMPTS.get(mode, _MODE_SYSTEM_PROMPTS["free"])
    if strict:
        system += _STRICT_SUFFIX

    messages: list[dict] = [
        {"role": "system", "content": system},
        {
            "role": "user",
            "content": f"Here is the paper:\n\n{_build_paper_context(title, abstract, content)}",
        },
        {"role": "assistant", "content": "I have read the paper. How can I help you?"},
    ]

    # Conversation history, capped to control context length on long threads.
    for msg in history[-12:]:
        if msg.get("role") in ("user", "assistant") and msg.get("content"):
            messages.append({"role": msg["role"], "content": msg["content"]})

    # Per-intent extra material provided together with this question.
    if mode in ("figure", "table") and attached_text.strip():
        messages.append(
            {
                "role": "user",
                "content": f"[Content provided by the user]\n{attached_text.strip()}",
            }
        )
        messages.append(
            {"role": "assistant", "content": "Understood, I will base my answer on it."}
        )
    if mode == "rewrite":
        examples = "\n\n---\n\n".join(e.strip() for e in style_examples if e.strip())
        if examples:
            messages.append({"role": "user", "content": f"[Style reference examples]\n{examples}"})
            messages.append(
                {"role": "assistant", "content": "I understand the style. Ask your question."}
            )
        if constraints.strip():
            messages.append({"role": "user", "content": f"[Constraints]\n{constraints.strip()}"})
            messages.append({"role": "assistant", "content": "Understood."})

    messages.append({"role": "user", "content": _build_question_content(question, images or [])})

    answer = _call_deepseek(messages, temperature=0.5, max_tokens=4096)

    warning: str | None = None
    if mode == "verify":
        missing = _check_quotes(answer, content)
        if missing:
            warning = (
                "以下引用未能在提供的全文摘录中找到,可能因摘录截断或引用不精确,请核对原文:"
                + "".join(f"\n- {q}" for q in missing)
            )
    return {"answer": answer, "warning": warning}


def _normalize_text(text: str) -> str:
    """Strip all whitespace and case for lenient quote matching."""
    return re.sub(r"\s+", "", text.lower())


def _check_quotes(answer: str, content: str) -> list[str]:
    """Return quoted passages in ``answer`` that were not found in ``content``.

    Used by verify mode to flag likely fabricated quotes. Only passages of at
    least 15 chars inside double quotes are considered. Quotes beyond a
    truncated excerpt are reported with a note rather than silently accepted.
    """
    if not content:
        return []
    norm_content = _normalize_text(content)
    missing: list[str] = []
    for quote in re.findall(r'["“]([^"“”\n]{15,})["”]', answer):
        norm_quote = _normalize_text(quote)
        if norm_quote and norm_quote not in norm_content:
            missing.append(f'"{quote}"')
    return missing


def batch_translate(
    repo: object,
    keys: list[str],
    target_lang: str = "zh",
) -> tuple[list[dict], list[dict]]:
    """Translate multiple papers, skipping those that already have translations.

    Returns (results, errors) where each result dict has at minimum a "key" field.
    Skipped entries include a "skipped": True field.
    """
    results: list[dict] = []
    errors: list[dict] = []

    for key in keys:
        # Check if translation already exists
        ai_data = repo.load_ai_data(key)
        existing = ai_data.get("translate", {}).get("result", {})
        if isinstance(existing, dict) and existing.get("title") and existing.get("abstract"):
            results.append(
                {
                    "key": key,
                    "skipped": True,
                }
            )
            continue

        # Load paper data
        record = repo.load(key)
        if record is None:
            errors.append({"key": key, "error": "Paper not found"})
            continue

        title = record.fields.get("title", "")
        abstract = record.fields.get("abstract", "")
        if not title and not abstract:
            errors.append({"key": key, "error": "Paper has no title or abstract"})
            continue

        try:
            result = translate_title_abstract(
                title=title,
                abstract=abstract,
                target_lang=target_lang,
            )
        except RuntimeError as e:
            errors.append({"key": key, "error": str(e)})
            continue

        repo.save_ai_data(key, {"translate": {"result": result}})
        results.append(
            {
                "key": key,
                "translated_title": result.get("title", ""),
                "translated_abstract": result.get("abstract", ""),
            }
        )

    return results, errors
