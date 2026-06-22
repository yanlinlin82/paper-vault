# Paper Vault Project Instructions

> General AI coding rules (scope control, code style, commits, etc.) are defined in `~/.config/zed/AGENTS.md`.
> This file contains only Paper Vault-specific overrides and additions.

## Context Management

- Before reading source files to understand the codebase, check `docs/` first. The `docs/overview.md` and `docs/architecture.md` files contain the project's high-level structure and design decisions.
- Write documentation under `docs/` using the existing conventions in that directory.

## Safety

- Never commit `data/` directory contents, `config.json` with real keys, or compiled artifacts.
- When changing file I/O or data layout, verify backward compatibility with existing `data/` structures.
