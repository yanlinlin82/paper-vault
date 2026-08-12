"""AI REST endpoints for the paper interpretation feature.

New AI endpoints live here (not in ``api.py``) per the project convention that
new endpoints go into service modules; business logic is in ``paper_vault.ai``.
``get_repo`` is imported lazily inside handlers to avoid a circular import with
``api.py`` (which includes this router).
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel

from paper_vault.ai import get_fulltext_for_key, interpret_paper

ai_router = APIRouter(prefix="/api/ai", tags=["ai"])


class InterpretRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    detail: str = "standard"  # brief | standard | detailed


@ai_router.post("/interpret")
def ai_interpret(req: InterpretRequest):
    from paper_vault.api import get_repo

    repo = get_repo()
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
    from paper_vault.api import get_repo

    get_repo().save_ai_data(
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
