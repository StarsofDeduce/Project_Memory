---
name: memory-distill
description: >-
  Distill durable cross-conversation project memory into a compact incremental JSON
  patch via `memory_commit` without rewriting the whole MEMORY.md file. Invoke only
  when organizing project memory or asked to distill a session.
---

# Memory Distill — Token-Efficient Incremental Commit

When updating project working memory, follow these strict token-saving rules:

1. **Never rewrite `MEMORY.md` directly with file-edit tools.** Always submit a compact structured JSON patch via `memory_commit` (MCP) or `mem commit --json '...'` (CLI).
2. **Keep every slot ultra-dense**:
   - `focus.goal`: 1 sentence (<= 160 chars) describing the active milestone.
   - `focus.status`: short status tag (e.g., `implementing`, `blocked on API key`, `ready to ship`).
   - `addDecisions`: ONLY durable architectural choices, non-obvious pitfalls, or hard constraints (<= 160 chars each). Use `supersedesId` when replacing an outdated decision.
   - `nextSteps`: 2–5 concrete, immediately actionable items. Drop completed items via `completeNextSteps`.
   - `sessionSummary`: 1 single line (<= 140 chars) capturing what actually changed in this session.
3. **Never copy project facts into client global memory** (e.g., ChatGPT Memory). Keep project facts strictly inside `MEMORY.md`.
4. **Respect `/memoff`**: Even if reading was suppressed during this chat, committing durable outcomes at session end is still expected.
