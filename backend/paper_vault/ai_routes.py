"""AI REST endpoints: interpretation, translation, summary and chat.

Business logic lives in ``paper_vault.ai``. ``get_repo`` is resolved through
``_api()`` at call time so tests can keep patching ``paper_vault.api.get_repo``
and so importing this module cannot create a cycle with ``api.py`` (which
includes this router).
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel

from paper_vault.ai import (
    chat_about_paper,
    get_fulltext_for_key,
    interpret_paper,
    summarize_paper,
    translate_text,
    translate_title_abstract,
)
from paper_vault.config import load_deepseek_config

ai_router = APIRouter(prefix="/api/ai", tags=["ai"])


def _api():
    from paper_vault import api

    return api


def _get_repo():
    return _api().get_repo()


class InterpretRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    detail: str = "standard"  # brief | standard | detailed


@ai_router.post("/interpret")
def ai_interpret(req: InterpretRequest):
    repo = _get_repo()
    content = get_fulltext_for_key(repo, req.key)
    result = interpret_paper(
        title=req.title,
        abstract=req.abstract or "",
        content=content,
        detail=req.detail,
    )
    result["created_at"] = datetime.now(UTC).isoformat()
    result["detail"] = req.detail
    repo.save_ai_data(req.key, {"interpret": result})
    return result


class ChatSaveRequest(BaseModel):
    key: str
    messages: list[dict] = []
    strict: bool = False


@ai_router.post("/chat/save")
def ai_chat_save(req: ChatSaveRequest):
    _get_repo().save_ai_data(
        req.key,
        {
            "chat": {
                "messages": req.messages,
                "strict": req.strict,
                "updated_at": datetime.now(UTC).isoformat(),
            }
        },
    )
    return {"status": "ok"}


@ai_router.get("/config")
def ai_config():
    cfg = load_deepseek_config()
    if cfg is None:
        return {"configured": False, "source": None}
    return {"configured": True, "source": cfg.source}


class TranslateRequest(BaseModel):
    key: str
    title: str
    abstract: str
    target_lang: str = "zh"


@ai_router.post("/translate")
def ai_translate(req: TranslateRequest):
    repo = _get_repo()

    # Check if translation already exists; if so, skip
    ai_data = repo.load_ai_data(req.key)
    existing = ai_data.get("translate", {}).get("result", {})
    if isinstance(existing, dict) and existing.get("title") and existing.get("abstract"):
        return existing

    result = translate_title_abstract(
        title=req.title,
        abstract=req.abstract,
        target_lang=req.target_lang,
    )
    # Persist the translation result so it's available for future requests
    # and synced into the search index.
    repo.save_ai_data(req.key, {"translate": {"result": result}})
    return result


class BatchTranslateRequest(BaseModel):
    keys: list[str]
    target_lang: str = "zh"


class TranslateTextRequest(BaseModel):
    text: str
    target_lang: str = "Chinese"


@ai_router.post("/translate-text")
def ai_translate_text(req: TranslateTextRequest):
    result = translate_text(text=req.text, target_lang=req.target_lang)
    return {"translated_text": result}


@ai_router.post("/translate-batch")
def ai_translate_batch(req: BatchTranslateRequest):
    repo = _get_repo()
    from paper_vault.ai import batch_translate

    results, errors = batch_translate(
        repo=repo,
        keys=req.keys,
        target_lang=req.target_lang,
    )
    for r in results:
        repo.db_index.sync_ai_data(r["key"], repo)
    return {"results": results, "errors": errors}


class SummarizeRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    content: str | None = None


@ai_router.post("/summarize")
def ai_summarize(req: SummarizeRequest):
    repo = _get_repo()
    result = summarize_paper(
        title=req.title,
        abstract=req.abstract or "",
        content=req.content or "",
    )
    repo.save_ai_data(req.key, {"summarize": {"result": result}})
    return result


class ChatRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    history: list[dict] = []
    question: str = ""
    mode: str = "free"  # free | figure | table | rewrite | verify
    strict: bool = False
    attached_text: str = ""  # figure legend / table text pasted by the user
    images: list[dict] = []  # [{"mime": "image/png", "data": "<base64>"}] for the model
    style_examples: list[str] = []  # rewrite mode: style reference examples
    constraints: str = ""  # rewrite mode: length / wording constraints


@ai_router.post("/chat")
def ai_chat(req: ChatRequest):
    repo = _get_repo()
    content = get_fulltext_for_key(repo, req.key)
    result = chat_about_paper(
        title=req.title,
        abstract=req.abstract or "",
        history=req.history,
        question=req.question,
        content=content,
        mode=req.mode,
        strict=req.strict,
        attached_text=req.attached_text,
        images=req.images or None,
        style_examples=tuple(req.style_examples),
        constraints=req.constraints,
    )
    return result
