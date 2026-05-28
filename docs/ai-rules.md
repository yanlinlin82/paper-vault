# AI Coding Rules (Detailed)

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

## Language

- All code, comments, commit messages, documentation, and PR descriptions must be in English.
- Variable names, function names, and type names must be descriptive English words or abbreviations.

## Code Changes

- Keep changes minimal and focused on the task. Do not reformat unrelated code or fix unrelated issues.
- Follow the existing code style. When in doubt, match the surrounding code.
- If a change affects public APIs, CLI commands, or data formats, update the corresponding docs and tests.

## Comments & Documentation

- Write comments only for non-obvious logic. Prefer self-explanatory code.
- If a design decision is non-trivial, leave a brief comment explaining why (not what).
- When adding a new doc, check if the information fits under an existing topic first.

## Safety

- Never hardcode secrets, API keys, tokens, or passwords.
- Never commit `data/` directory contents, `config.json` with real keys, or compiled artifacts.
- When changing file I/O or data layout, verify backward compatibility with existing `data/` structures.

## Testing

- Add or update tests for new behaviors. Tests are as important as the code itself.
- Use `tmp_path` for file I/O tests. Mock network calls.
- Make tests deterministic — no reliance on real network, random ports, or external state.
- Keep the test suite fast. Avoid unnecessary setup in each test.

## Commit Messages

- Subject: imperative mood, capitalized, ≤50 chars. No prefix (no `feat:`, `fix:`).
- Body (if needed): bullet list, wrap at 72 chars. Explain what and why, not how.
- Return the commit message as plain text, no code block, no extra output.

## Avoiding Complexity

- If a solution requires deep nesting of conditionals or loops, step back and simplify.
- Prefer flat error handling over deeply nested try/except blocks.
- Avoid clever one-liners. Readability over brevity.
- If a function does more than one thing, split it.
