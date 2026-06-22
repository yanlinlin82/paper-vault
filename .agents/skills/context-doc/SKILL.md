---
name: context-doc
description: Document codebase subsystems to avoid repeated re-extraction. Use when you need to understand a module, file, or subsystem you have read before, or when reading new code you may need to reference again later.
---

# Context Documentation

Prevents repeated reading of the same source files across conversations by persisting key knowledge into `docs/`.

## When to Activate

- You have previously read a file or module and now need to reference it again.
- You are about to read a non-trivial module for the first time (consider documenting it for future reuse).
- The user asks a question that requires understanding of a codebase area not yet covered in `docs/`.

## Workflow

### Step 1: Check existing documentation

Before reading any source file for context, check if `docs/` already covers it:

- `docs/overview.md` — project-wide overview
- `docs/architecture.md` — architecture and key design decisions
- Other `docs/*.md` files — component-specific or subsystem docs

If the relevant doc exists, read it instead of source files and skip to Step 3.

### Step 2: Read and document

1. Read the relevant source files (or their key sections).
2. Extract only what is directly relevant to the question: entry points, data flow, key functions/types, design intent.
3. If no doc exists for this subsystem, create a new `docs/<topic>.md`.
4. If a doc already exists but is incomplete or outdated, update it with the new findings.
5. Write in the same style as existing `docs/` files: clear section headers, code references, minimal verbosity.

### Step 3: Reference, don't re-read

When providing context in your response:

- Reference the doc section, e.g. "see `docs/architecture.md` section 3.2 for the data flow."
- Do not dump raw file contents into your response unless specifically asked.
- Do not re-read the same source files you already know from the doc.
