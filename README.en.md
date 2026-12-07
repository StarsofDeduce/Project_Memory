<div align="center">

# Project_Memory

**Cross-conversation, token-efficient project memory engine for any AI client**

*Automatic cross-chat continuity · Hard token budgets · `/memoff` read-silent / write-kept · 0-Token cross-project section routing · ChatGPT memory conflict guard*

[简体中文](./README.md) | **English**

![Node](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue.svg)
![Local-First](https://img.shields.io/badge/Engine-0--Token%20Local%20Core-brightgreen)

</div>

---

## Why Project_Memory?

Working across multiple AI chats on real projects usually suffers from four friction points:
1. Manually referencing old chats or re-explaining architecture every time you start a thread.
2. Letting LLMs freely append/rewrite Markdown memory files wastes thousands of tokens and bloats endlessly.
3. Cross-project memory often forces the model to `read_file` entire external documents, burning context budget.
4. Clients with built-in long-term memory (like ChatGPT Memory) clash with up-to-date repository state.

**Project_Memory** adopts the same **"Thin Local Core + Multi-Shell"** architecture as [Project_Criterion](https://github.com/StarsofDeduce/Project_Criterion):
- **0-Token Local Core (`@project-memory/core`)**: compact directory tree with fingerprint caching, zero-pollution `.git/info/exclude`, strict token-budget rendering, cold archiving, `/memoff` gating, cross-project registry & section slicing.
- **Three-Tier Client Coverage**:
  - **Tier A — Native Hooks**: Antigravity (`PreInvocation` / `PostToolUse` / `Stop`) and Claude Code (`UserPromptSubmit` / `PostToolUse` / `Stop`).
  - **Tier B — Minimal Stdio MCP**: Zero external SDK dependencies, only 4 meta-tools (`memory_read`, `memory_commit`, `memory_link`, `memory_control`) for Cursor, Codex, Windsurf, Cline, Claude Desktop.
  - **Tier C — Web / Non-MCP Clients**: Conflict-free Custom Instructions guard + `mem export` / `mem ingest` bridge for ChatGPT Web, Gemini Web, and Claude Web.

---

## Key Capabilities

- **Fixed-Budget 6-Section `MEMORY.md` (Default ≤ 1,200 tokens)**:
  - `Active Focus`, `Project Map` (0-token fingerprint-cached compact tree), `Decisions & Pitfalls` (ID-deduped, max 12), `Next Steps` (max 6), `Rolling Sessions` (last 5 one-liners; older entries auto-archived to `~/.project-memory/archives/`), and `Linked Projects` (L0 1-line path pointers only).
- **Zero-Pollution Git Default**: Automatically excludes `MEMORY.md` in `.git/info/exclude`; toggle to shared repo tracking anytime via `mem git-mode tracked`.
- **`/memoff` Zero-Leak Gate**: Evaluated in `PreInvocation` / `UserPromptSubmit` *before* injecting memory—so `/memoff` leaks 0 tokens on read while `Stop` still persists updates.
- **Non-Project Smart Routing**: Standalone folders get local `MEMORY.md`; unsafe generic folders (`$HOME`, `/`, Desktop) or web chats route to `~/.project-memory/general/MEMORY.md` as a first-class project.
- **0-Token Cross-Project Section Slicing**: Global `~/.project-memory/registry.json` maintains L0 fingerprints. When a prompt mentions a linked project, the local router slices only the 1–2 relevant sections (≤ 350 tokens) instead of having the model read whole external files.
- **Conflict-Free with ChatGPT Native Memory**: Every injection is wrapped in `<project-memory authority="workspace-ssot" conflict-policy="override-client-memory-for-project-facts">`, keeping client memory strictly for personal user preferences and forbidding project duplication.

---

## Quick Start

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install
npm run build
npm test

# Install lossless hooks + minimal MCP + micro-skills
node packages/cli/dist/bin.js install all

# Or use CLI directly
node packages/cli/dist/bin.js init
node packages/cli/dist/bin.js status
node packages/cli/dist/bin.js export --client chatgpt --lang en
```

See [docs/INSTALL.md](./docs/INSTALL.md), [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md), [docs/CLIENT_PROTOCOLS.md](./docs/CLIENT_PROTOCOLS.md), and [docs/AGENT_ADAPTATION_PROMPT.md](./docs/AGENT_ADAPTATION_PROMPT.md) for complete guides.
