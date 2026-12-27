<div align="center">

# Project_Memory

**Cross-conversation, token-efficient project memory engine for any AI client**

<sub>Automatic cross-chat continuity · 6-section hard budgets · `/memoff` read-silent / write-kept · 0-Token cross-repo slicing · ChatGPT conflict guard</sub>

<p>
  <a href="./README.md">简体中文</a>
  &nbsp;·&nbsp;
  <strong>English</strong>
  &nbsp;·&nbsp;
  <a href="./README.ja.md">日本語</a>
  &nbsp;·&nbsp;
  <a href="./README.fr.md">Français</a>
</p>

<p>
  <a href="#architecture-overview">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#core-design-highlights">Highlights</a>
  &nbsp;·&nbsp;
  <a href="#installation">Installation</a>
  &nbsp;·&nbsp;
  <a href="#daily-cli-commands">CLI</a>
  &nbsp;·&nbsp;
  <a href="#documentation">Docs</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.x">
  <img src="https://img.shields.io/badge/Engine-0--Token%20Local%20Core-10b981?style=flat-square" alt="0-Token Local Core">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=flat-square" alt="MIT License"></a>
</p>

</div>

---

## Why Project_Memory?

Working across multiple AI chats on real projects usually suffers from four friction points:

1. **Manually referencing old threads or re-explaining architecture** every time you open a fresh conversation;
2. **Burning massive tokens letting LLMs rewrite Markdown memory files** — files grow endlessly and full rewrites waste context;
3. **Blindly calling `read_file` across external repositories**, consuming thousands of tokens and losing focus;
4. **Native client long-term memory (e.g., ChatGPT Memory)** colliding with current repository reality.

**Project_Memory mirrors the "Light Core + Multi-Shell" architecture of [Project_Criterion](https://github.com/StarsofDeduce/Project_Criterion)**:

- **0-Token Local Core (`@project-memory/core`)**: compact directory-tree fingerprinting, Git-clean `.git/info/exclude` isolation, hard-budget rendering, cold archiving, `/memoff` gating, cross-project registry, and section slicing all execute locally in milliseconds at 0 tokens;
- **Three-Tier Client Coverage**:
  - **Tier A — Native Hooks** (Antigravity / Claude Code): seamless automatic read/write plus zero-leak `/memoff` interception;
  - **Tier B — Minimal Stdio MCP** (Cursor / Codex / Windsurf / Cline / Claude Desktop): zero external SDK dependencies, only 4 meta-tools;
  - **Tier C — Web / Non-MCP Clients** (ChatGPT / Gemini Web / Claude Web): conflict-free Custom Instructions protocol + `mem export` / `mem ingest` round-trip bridge.

## Architecture Overview

```mermaid
flowchart LR
    A["Client Shells<br/>Hooks · MCP · Web CLI"] --> B["@project-memory/core<br/>0-Token Local Engine"]
    B --> C["6-Section Budget<br/>≤1200t + Archive"]
    B --> D["/memoff Gate<br/>Silent Read · Write Kept"]
    B --> E["Cross-Repo Slicer<br/>+ Authority Envelope"]
```

---

## Core Design Highlights

### 1. Token-Budgeted 6-Section `MEMORY.md`

Each repository maintains a root `MEMORY.md` excluded via `.git/info/exclude` by default (**zero Git working-tree pollution**; switch anytime via `mem git-mode tracked`). Default budget is **≤ 1,200 tokens**, updated solely via tiny incremental JSON patches (~80 tokens) — never full-file LLM rewrites:

| Section | Budget Cap | Behavior |
| :--- | :---: | :--- |
| `Active Focus` | `≤180t` | Overwrite-style goal, status, and blockers |
| `Project Map` | `≤280t` | **0-token local compact tree** ignoring `node_modules/.git/dist`, skipped when fingerprint is unchanged |
| `Decisions & Pitfalls` | `≤300t` | Short IDs (`D1/P1/C1`) supporting superseding/dedup, max 12 active entries, overflow archived |
| `Next Steps` | `≤140t` | Up to 6 actionable steps; completed items auto-pruned |
| `Rolling Sessions` | `≤180t` | **Last 5 one-line summaries only**; entry #6+ auto-archived to `~/.project-memory/archives/<project-id>/YYYY-MM.md` |
| `Linked Projects` | `≤120t` | Single-line L0 fingerprint + absolute path (~15 tokens/entry) |

### 2. Automatic End-of-Turn Updates (`deterministic` / `hybrid` / `llm`)

- **Track 1 (Always-on 0-Token)**: refreshes directory tree, Git branch, modified files, heuristic JSONL session summary, and local registry at turn end.
- **Track 2 (Configurable)**:
  - `hybrid` (default, zero external API needed): only prompts the active agent for a tiny JSON patch when substantive code changes occurred without an existing `memory_commit` (with built-in `continuationActive` / `stop_hook_active` loop guards).
  - `llm` (zero main-thread tokens): runs a silent background subprocess against local Ollama or any inexpensive OpenAI-compatible model after `Stop`.
  - `deterministic`: pure 0-token local mode.

### 3. `/memoff`: Zero-Token-Leak Read Suppression with Preserved Writes

- Read hooks attach to **`PreInvocation`** (Antigravity) and **`UserPromptSubmit`** (Claude Code) to intercept `/memoff` *before* injecting memory:
  - Skips injection (**0 leaked tokens**) while marking `readSuppressed=true, writeEnabled=true`;
  - `Stop` still updates `MEMORY.md` normally at session end;
  - Type `/memon` mid-session to restore reads anytime.

### 4. Smart Routing for Non-Project Chats

- **Git repositories** → `<repoRoot>/MEMORY.md`
- **Standalone folders** → `<cwd>/MEMORY.md`
- **System root / `$HOME` / Desktop / web chats without `cwd`** → `~/.project-memory/general/MEMORY.md`, registered as a first-class linkable node.

### 5. Cross-Project Linking: 0-Token Local Registry + Section Slicing

- Every update syncs a one-line fingerprint to `~/.project-memory/registry.json`, auto-discovers sibling and local dependency repos, or binds manually via `mem link <path>`.
- Local 0-token keyword/project matching injects **0 tokens** when no external project is mentioned, and slices only **1–2 targeted sections** (e.g., `decisions` + `focus`, capped at 350 tokens) when referenced — saving **80%+ tokens**.

### 6. Zero Conflict with ChatGPT / Client Global Memory

- Every injection/export is wrapped in `<project-memory authority="workspace-ssot" conflict-policy="override-client-memory-for-project-facts">`.
- Enforces strict scope separation: **client global memory handles cross-project personal preferences; `MEMORY.md` is the sole SSOT for project facts**.

---

## Installation

> [!TIP]
> Complete verification, troubleshooting, and lossless uninstall instructions live in [docs/INSTALL.md](./docs/INSTALL.md).

### 1. Build & Test (Node >= 20)

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install
npm run build
npm test
```

### 2. One-Command Idempotent Host Install (Never Overwrites Existing Hooks)

```bash
# Install native Antigravity plugin (auto-syncs junctions into T3 Code isolated profiles)
node packages/cli/dist/bin.js install antigravity

# Losslessly merge Claude Code hooks (~/.claude/settings.json) & skills
node packages/cli/dist/bin.js install claude-code

# Losslessly merge Codex hooks (~/.codex/hooks.json) & skills
node packages/cli/dist/bin.js install codex

# Install all hosts (pass --no-t3 to skip T3 Code auto-junction)
node packages/cli/dist/bin.js install all
```

Optional global CLI link & MCP registration:

```bash
npm link -w @project-memory/cli
claude mcp add project-memory -- node "<abs-path-to-Project_Memory>/packages/cli/dist/bin.js" mcp
codex mcp add project-memory -- node "<abs-path-to-Project_Memory>/packages/cli/dist/bin.js" mcp
```

---

## Daily CLI Commands

```bash
# Initialize / inspect / read project MEMORY.md (defaults to .git/info/exclude)
mem init
mem status
mem read

# Submit a compact incremental JSON patch manually
mem commit --json '{
  "focus": {"goal": "Finish auth refactor", "status": "implementing"},
  "addDecisions": [{"kind": "decision", "text": "Standardize on JWT RS256"}],
  "sessionSummary": "Completed token signing module"
}'

# Link sibling repo & fetch targeted sections
mem link ../Project_criterion
mem fetch-link Project_criterion --sections focus,decisions

# Switch Git tracking mode (local-exclude | tracked)
mem git-mode tracked

# Switch distillation mode (deterministic | hybrid | llm)
mem config --distill deterministic

# Export conflict-safe bundle for ChatGPT / Gemini Web & ingest patch back
mem export --client chatgpt --clipboard
mem ingest --file ./patch.txt
```

---

## Bridge-Ready Fusion with Project_Criterion

`Project_Memory` shares package conventions, TypeScript baselines, zero-SDK Stdio MCP framing, and `HostAdapter` contracts with `Project_Criterion`, exposing `createCriterionMemoryBridge()` inside `@project-memory/core` for conflict-free parallel execution or direct future consolidation. See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

---

## Documentation

- Architecture & Criterion Bridge Design: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- Installation, Verification & Uninstall Guide: [docs/INSTALL.md](./docs/INSTALL.md)
- Multi-Client Integration & Conflict Guard Protocols: [docs/CLIENT_PROTOCOLS.md](./docs/CLIENT_PROTOCOLS.md)
- Standardized Adaptation Prompt for New AI Clients: [docs/AGENT_ADAPTATION_PROMPT.md](./docs/AGENT_ADAPTATION_PROMPT.md)
- License: [MIT License](./LICENSE)
