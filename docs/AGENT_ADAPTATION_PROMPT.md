# Agent Adaptation Prompt Specification (`AGENT_ADAPTATION_PROMPT.md`)

Use these standardized prompts to let any Coding Agent extend `Project_Memory` to a new AI host or integrate it into `Project_Criterion`.

---

## Scenario 1: Add a Native Hook Adapter for a New Host (Cursor / Codex / Windsurf / OpenCode)

Replace `<TARGET_AGENT>` and send inside the `Project_Memory` repository:

```markdown
你正在为 Project_Memory 新增原生宿主适配器：<TARGET_AGENT>。
1. 先阅读 docs/ARCHITECTURE.md、packages/adapters/src/types.ts、antigravity.ts 与 claude-code.ts。
2. 核实 <TARGET_AGENT> 的真实 Hook / MCP / Rules 契约（禁止猜测字段名；缺失 Hook 能力时优雅降级至 MCP + 极简 Rules 锚点）。
3. 在 packages/adapters/src/<target-agent>.ts 实现 HostAdapter（normalizeEvent + formatOutput）与幂等无损的 install/uninstall：
   - 读取注入必须尽量挂在可见用户首条输入（prompt）的事件上，以保证 `/memoff` 在模型读记忆前 0-Token 拦截生效；
   - 放行或静默轮次返回最简空结构（0 冗余 Token）；
   - Stop 事件必须映射防死循环标志 continuationActive；
   - 安装禁止覆盖用户既有 Hooks/配置，卸载可干净还原；路径兼容 Windows/macOS/Linux。
4. 在 packages/core/src/types.ts、packages/adapters/src/index.ts 与 packages/cli/src/bin.ts 注册该宿主，并更新 README.md / docs/CLIENT_PROTOCOLS.md。
5. 在 packages/adapters/src/adapters.test.ts 补齐协议转换、`/memoff` 零泄漏、幂等安装与无损卸载测试，确保 `npm run build && npm run typecheck && npm test` 全绿。
```

---

## Scenario 2: Merge `Project_Memory` into `Project_Criterion` as a Built-in Domain

When ready to unify `Project_Memory` into `Project_Criterion`:

```markdown
你正在将 Project_Memory 融合进 Project_Criterion 作为内建 `memory` 域。
1. 阅读 Project_Memory/packages/core/src/criterion-bridge.ts 与 Project_criterion/packages/core/src/engine.ts。
2. 复用 `createCriterionMemoryBridge()` 将 CriterionEvent（session_start / user_prompt / post_tool_use / stop）映射到 MemoryEngine，避免在同一个宿主中启动两次 Node 子进程。
3. 在 Criterion 配置中新增 `domains.memory` 开关与 `memory` 子配置节，默认保持与独立版完全一致的 `MEMORY.md` 格式、`.git/info/exclude` 零污染策略与 `/memoff` 行为。
4. 保留 Project_Memory 独立 CLI/MCP 的向后兼容性，并运行两个仓库的全量测试验证零回归。
```
