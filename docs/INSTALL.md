# Installation & Verification Guide (`INSTALL.md`)

## 1. Prerequisites

- **Node.js**: `>= 20.0.0`
- **Git**: `>= 2.30` (optional; non-Git folders and general inbox workspaces work without Git)
- **Fixed Clone Path**: Clone `Project_Memory` into a stable directory (e.g. `~/tools/Project_Memory` or `D:\Tools\Project_Memory`). Installed host hooks reference the compiled `packages/cli/dist/bin.js` path; if you move the folder later, re-run `install` to refresh paths automatically.

---

## 2. Build & Self-Test

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install
npm run build
npm run typecheck
npm test
```

All test suites (`core`, `adapters`, `mcp`, `cli` E2E) must pass with zero TypeScript errors.

---

## 3. Host Installation (Idempotent & Lossless)

```bash
# Antigravity native plugin (~/.gemini/config/plugins/project-memory/)
# Automatically links into all T3 Code isolated Antigravity provider instances
# under ~/.t3/userdata/providers/antigravity/*/config/plugins/ (disable via --no-t3)
node packages/cli/dist/bin.js install antigravity

# Claude Code lossless hook merge (~/.claude/settings.json + skills)
node packages/cli/dist/bin.js install claude-code

# Codex lossless hook merge (~/.codex/hooks.json + skills)
node packages/cli/dist/bin.js install codex

# Install all supported native hosts (add --no-mcp to skip MCP config, --no-t3 to skip T3 Code links)
node packages/cli/dist/bin.js install all
```

Optional global `mem` CLI command & MCP registration:
```bash
npm link -w @project-memory/cli
claude mcp add project-memory -- node "<abs-path-to-Project_Memory>/packages/cli/dist/bin.js" mcp
codex mcp add project-memory -- node "<abs-path-to-Project_Memory>/packages/cli/dist/bin.js" mcp
```

---

## 4. Four-Step Post-Install Verification

```bash
# 1. Inspect workspace resolution, budget, and registry status
node packages/cli/dist/bin.js status

# 2. Smoke-test /memoff zero-leak suppression on Antigravity PreInvocation
echo '{"conversationId":"verify-off","cwd":".","hookEventName":"PreInvocation","lastUserInput":"/memoff hello"}' | node packages/cli/dist/bin.js hook antigravity pre-invocation

# 3. Smoke-test normal first-turn budgeted memory injection
echo '{"conversationId":"verify-on","cwd":".","hookEventName":"PreInvocation","lastUserInput":"what is our next step?"}' | node packages/cli/dist/bin.js hook antigravity pre-invocation

# 4. Smoke-test zero-dependency Stdio MCP handshake
echo '{"jsonrpc":"2.0","id":1,"method":"initialize"}' | node packages/cli/dist/bin.js mcp
```

Expected results:
- Step 2 outputs no project memory to the model (`systemMessage: ""`, optional `user_markdown` notice only).
- Step 3 outputs `<project-memory ... authority="workspace-ssot">` inside `injectSteps`.
- Step 4 returns `serverInfo.name: "project-memory-mcp"`.

---

## 5. Configuration & Tuning

All personal configuration lives in `~/.project-memory/config.yaml` (override home via `PROJECT_MEMORY_HOME`). Per-project overrides live in `~/.project-memory/projects/<hash>.yaml`.

Example `~/.project-memory/config.yaml`:
```yaml
gitTrackMode: local-exclude   # or "tracked" to commit MEMORY.md to git
distillMode: hybrid           # deterministic | hybrid | llm
budgets:
  totalTokens: 1200
  linkedSliceTokens: 350
llm:
  enabled: false
  provider: ollama            # ollama | openai-compatible
  baseUrl: http://127.0.0.1:11434
  model: qwen2.5:7b
  apiKeyEnv: PROJECT_MEMORY_LLM_API_KEY
```

---

## 6. Lossless Uninstall

```bash
# Removes only Project_Memory hooks/plugins/skills; never deletes user hooks or MEMORY.md files
node packages/cli/dist/bin.js uninstall all
```
