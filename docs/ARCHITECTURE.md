# Project_Memory Architecture

## 1. Carrier Strategy: Thin 0-Token Core + Three-Tier Shells

Aligned with `Project_Criterion`, Project_Memory keeps all deterministic indexing, budgeting, slicing, and archival inside a local TypeScript CLI core (`0 tokens`), while attaching thin shells to reach every AI client:

| Layer | Carrier | Responsibility | Token Cost |
| :--- | :--- | :--- | :--- |
| **Core Engine** | `@project-memory/core` | Workspace resolution, compact tree fingerprinting, 6-section budgeted Markdown compiler, cold archive, `/memoff` gate, global registry, 0-token cross-project section router, conflict envelope | **0 tokens** |
| **Tier A: Auto Hooks** | `@project-memory/adapters` (Antigravity / Claude Code) | Deterministic interception on `PreInvocation` / `UserPromptSubmit`, `PostToolUse`, `Stop` | 0 tokens on `/memoff` or idle turns; ≤ 1,200 tokens once per session |
| **Tier B: Control Plane** | `@project-memory/mcp` | Zero-dependency Stdio JSON-RPC 2.0 MCP exposing 4 meta-tools (`memory_read`, `memory_commit`, `memory_link`, `memory_control`) | ~450 tokens schema |
| **Tier C: Web Bridge** | `@project-memory/adapters` + `mem export/ingest` | Conflict-safe Custom Instructions + copy/paste startup bundle & `MEMORY_PATCH` ingestion for ChatGPT/Gemini Web | Budgeted on export |
| **Semantic Depth** | `skills/memory-*` | Progressive on-demand micro-skills for distillation and cross-project alignment | **0 tokens** unless invoked |

---

## 2. Token Budget & Anti-Bloat Math

Without strict bounds, project memory files grow monotonically across weeks of sessions. Project_Memory enforces three hard ceilings:

1. **Per-Section Budgets** (configurable in `~/.project-memory/config.yaml`):
   - `focus`: ≤ 180 tokens (overwrite-in-place)
   - `decisions`: ≤ 300 tokens (max 12 deduplicated IDs; overflow archived)
   - `next`: ≤ 140 tokens (max 6 active items)
   - `map`: ≤ 280 tokens (max depth 3, max 8 entries/dir with `(+N more)` folding, fingerprint-cached)
   - `sessions`: ≤ 180 tokens (FIFO cap of 5 one-liners; #6+ archived to `~/.project-memory/archives/<projectId>/YYYY-MM.md`)
   - `links`: ≤ 120 tokens (L0 1-line index with absolute path + 1-line summary only)
2. **Total Injection Ceiling** (`totalTokens: 1200`):
   - Priority order on trim: `focus > decisions > next > map > sessions > links`.
   - Injected **once per session** (`session.memoryInjected = true`), never repeated on turn 2+.
3. **Incremental JSON Patch Writes**:
   - Models never rewrite `MEMORY.md`. A typical `memory_commit` call transmits ~60–150 tokens of structured JSON; `@project-memory/core` merges, deduplicates, archives overflow, and re-renders atomically (`tmp + rename`).

---

## 3. Lifecycle Flow & `/memoff` Zero-Leak Guarantee

Why `PreInvocation` (Antigravity) and `UserPromptSubmit` (Claude Code) instead of `SessionStart`?
Because `SessionStart` fires *before* the user's first prompt is visible. Putting first-turn injection in `PreInvocation` / `UserPromptSubmit` guarantees:

1. If the user's first message includes standalone `/memoff` → session marks `readSuppressed = true, writeEnabled = true` and injects **0 tokens**.
2. Otherwise → injects budgeted `<project-memory>` once and marks `memoryInjected = true`.
3. On `Stop` → Track 1 (0-token deterministic update) **always runs**, even when `readSuppressed === true`. Track 2 (`hybrid` single-shot commit nudge or `llm` detached background distiller) obeys strict loop guards (`continuationActive`, `stop_hook_active`, `stopPromptCount < 1`, `PROJECT_MEMORY_HOOK_DEPTH`).

---

## 4. 0-Token Cross-Project Linking & Section Slicing

```text
User Prompt ("Align Project_Memory adapter contract with Project_Criterion")
       │
       ▼ (0-token local router)
~/.project-memory/registry.json  ── match "Project_Criterion" + intent "contract"
       │
       ▼ (extractMemorySections: only `decisions` + `map`, cap 350 tokens)
<linked-project-slice project="Project_criterion" sections="decisions,map">
```

- External `MEMORY.md` paths are stored in `## 6. Linked Projects` for human transparency and universal portability.
- The AI never needs to call `read_file` on whole external files; either the local router pre-slices the matched section automatically (Hook hosts), or the model calls `memory_link(action="fetch_section", ...)` (MCP hosts).

---

## 5. Seamless Integration Roadmap with `Project_Criterion`

Project_Memory is designed to live independently first and later merge cleanly into `Project_Criterion`:

1. **Identical Monorepo Conventions**: TypeScript 5.8 composite builds, NodeNext ESM, `node --test`, minimal `yaml` dependency, `~/.project-memory/` isolated home (parallel-safe with `~/.criterion/`).
2. **Adapter Contract Parity**: `HostAdapter` (`normalizeEvent` / `formatOutput`), `InstallOptions`, `InstallResult`, and lossless hook merging follow the exact patterns of `@criterion/adapters`.
3. **Built-in Bridge (`packages/core/src/criterion-bridge.ts`)**: `createCriterionMemoryBridge()` directly consumes Criterion's `CriterionEvent` shape and returns a `domain: 'memory'` result, allowing `Project_Criterion` to mount `@project-memory/core` as a first-class domain without running duplicate hook processes.
