# AI Coding Rules (Detailed Reference)

> The authoritative project-level rules are in `AGENTS.md`. This file provides additional detail for specific areas that benefit from deeper explanation.

## Planning

- Think before writing code. Understand the context, inputs, outputs, and edge cases.
- Identify which files need to change before editing anything.
- If a request is ambiguous, clarify your approach with an example before making broad edits.
- No speculative changes without a clear request.

## Simplicity

- Prefer the simplest solution that works. No unnecessary abstraction, indirection, or patterns.
- Avoid duplication: reuse existing utilities, helpers, and conventions.
- A duplicated function is worse than a shared one; a shared function that is only called once is worse than inline code.
- Do not over-engineer for speculative future needs. Solve today's problem today.

## Avoiding Complexity

- If a solution requires deep nesting of conditionals or loops, step back and simplify.
- Prefer flat error handling over deeply nested try/except blocks.
- Avoid clever one-liners. Readability over brevity.
- If a function does more than one thing, split it.

## Safety

- When changing file I/O or data layout, verify backward compatibility with existing `data/` structures.

## See Also

- `AGENTS.md` — project-level instructions (always loaded)
- `.agents/skills/context-doc/SKILL.md` — skill for documenting codebase context
