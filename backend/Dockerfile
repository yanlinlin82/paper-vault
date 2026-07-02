FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:latest /uv /bin/uv

WORKDIR /app

COPY pyproject.toml README.md uv.lock .
COPY backend/ ./backend/

RUN uv sync --no-dev --extra server --frozen && \
    chmod -R a+rX /app/.venv /app/backend

ENV PATH="/app/.venv/bin:$PATH"

EXPOSE 8000

CMD ["uvicorn", "paper_vault.api:app", "--host", "0.0.0.0", "--port", "8000"]
