# Paper Vault Project Instructions

## Core Principles

- Stay focused on the exact question asked. Do not expand scope, speculate on unrelated problems, or enumerate possibilities not requested.
- Reason briefly and purposefully. If you catch yourself writing a long internal monologue about edge cases the user did not mention, stop and refocus.
- If the question is ambiguous, ask a single specific clarifying question. Do not list multiple interpretations.
- Do not fix unrelated issues, refactor code not involved in the task, or add features not requested.

## Context Management

- Before reading source files to understand the codebase, check `docs/` first. The `docs/overview.md` and `docs/architecture.md` files contain the project's high-level structure and design decisions.
- If you read the same file, module, or subsystem more than once across interactions, stop and create or update a documentation entry under `docs/` so that knowledge is persisted and does not need to be re-extracted.
- When providing context in your response, include only what is directly relevant to the question. Prefer references to documentation sections (e.g. "see `docs/architecture.md` section 3.2") over dumping raw file contents.
- Do not re-read files you already have access to from the current context. If you previously read a file in this conversation, refer to your existing knowledge of it.

## Code Style

- 2-space indentation, semicolons for JS/TS.
- Imports: standard library first, then third-party, then local modules.
- Remove unused imports. No trailing spaces. End files with exactly one trailing newline.
- No trailing commas in JSON.
- Naming: `kebab-case` for files/directories, `PascalCase` for classes/types/interfaces, `camelCase` for functions/variables.
- Prefer simple, maintainable solutions over clever or abstract ones.

## Engineering

- Keep changes minimal and focused on the task. Do not reformat unrelated code.
- Follow the existing code style and patterns. When in doubt, match surrounding code.
- Avoid duplication. Reuse existing utilities, helpers, and conventions.
- Do not over-engineer for speculative future needs. Solve today's problem today.
- If a change affects public APIs, CLI commands, data formats, or behavior, update corresponding docs and tests.

## Testing

- Add or update tests for new behaviors. Tests are as important as the code itself.
- Use `tmp_path` for file I/O tests. Mock network calls.
- Make tests deterministic. Keep the test suite fast.

## Safety

- Never hardcode secrets, API keys, or passwords.
- Never commit `data/` directory contents, `config.json` with real keys, or compiled artifacts.

## Commit Messages

- Subject: imperative mood, capitalized, ≤50 chars. No prefix (no `feat:`, `fix:`).
- Body (if needed): bullet list, wrap at 72 chars. Explain what and why, not how.
- Return as plain text, no code block, no extra output.
