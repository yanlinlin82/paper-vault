from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Literal

from paper_vault.config import load_deepseek_config

DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions"
DEEPSEEK_MODEL = "deepseek-v4-flash"
# Non-thinking mode (default): no "thinking" param sent

Role = Literal["system", "user", "assistant"]


def _get_config():
    cfg = load_deepseek_config()
    if cfg is None:
        raise RuntimeError(
            "DeepSeek API key is not configured. "
            "Create ~/.config/paper-vault/config.json with "
            "'deepseek.api_key' or 'deepseek.api_key_command'."
        )
    return cfg


DEFAULT_MODEL = "deepseek-v4-flash"


def _call_deepseek(
    messages: list[dict[str, str]],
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


def chat_about_paper(
    title: str,
    abstract: str,
    history: list[dict[str, str]],
    question: str,
) -> str:
    """Answer a follow-up question about the paper, keeping conversation history."""
    system_prompt = (
        "You are a helpful research assistant. You have access to the following paper. "
        "Answer the user's questions based on the paper content. Be precise and "
        "cite specific details when possible."
    )

    paper_context = f"Title: {title}\nAbstract: {abstract}"

    messages: list[dict[str, str]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": f"Here is the paper:\n\n{paper_context}"},
        {"role": "assistant", "content": "I have read the paper. How can I help you?"},
    ]

    # Append conversation history (without the initial system+paper setup)
    for msg in history:
        if msg["role"] in ("user", "assistant"):
            messages.append({"role": msg["role"], "content": msg["content"]})

    messages.append({"role": "user", "content": question})

    return _call_deepseek(messages, temperature=0.5, max_tokens=4096)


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
