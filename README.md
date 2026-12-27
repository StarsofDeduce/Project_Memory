<div align="center">

# Project_Memory

**跨对话、极致省 Token、适用于任何 AI 客户端的项目型 Agent 记忆引擎**

<sub>跨对话自动生效 · 6 分区硬预算防膨胀 · `/memoff` 读静默写保留 · 0-Token 跨项目切片路由 · ChatGPT 防冲突</sub>

<p>
  <strong>简体中文</strong>
  &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
  &nbsp;·&nbsp;
  <a href="./README.ja.md">日本語</a>
  &nbsp;·&nbsp;
  <a href="./README.fr.md">Français</a>
</p>

<p>
  <a href="#架构总览">架构总览</a>
  &nbsp;·&nbsp;
  <a href="#核心设计亮点">核心亮点</a>
  &nbsp;·&nbsp;
  <a href="#安装规范">安装规范</a>
  &nbsp;·&nbsp;
  <a href="#日常常用命令">常用命令</a>
  &nbsp;·&nbsp;
  <a href="#文档导航">文档导航</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.x">
  <img src="https://img.shields.io/badge/Engine-0--Token%20Local%20Core-10b981?style=flat-square" alt="0-Token Local Core">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=flat-square" alt="MIT License"></a>
</p>

</div>

---

## 为什么做 Project_Memory？

日常用 AI Agent（Antigravity、Claude Code、Cursor、Codex、ChatGPT 等）做项目时，记忆管理常陷入四个痛点：

1. **每次开新对话都要手动 `@旧对话` 或重新解释背景**，上下文断层严重；
2. **让 AI 自己读写 Markdown 记忆文件极度费 Token**——文件越滚越大，且每次修改都要重写全文；
3. **跨项目协作时让 AI 顺着绝对路径 `read_file` 外部文档**，动辄吃掉几千 Token 甚至走丢上下文；
4. **ChatGPT 等自带全局长期记忆的客户端**，容易把旧项目的过时细节混进全局记忆，和当前仓库状态打架。

**Project_Memory 采用与 [Project_Criterion](https://github.com/StarsofDeduce/Project_Criterion) 同构的「轻核 + 多壳」混合架构**：

- **本地 0-Token 核心引擎（`@project-memory/core`）**：目录树压缩与指纹缓存、Git 零污染隔离、硬预算渲染、冷库归档、`/memoff` 门控、跨项目注册表与按节切片路由全部在本地毫秒级 0-Token 完成；
- **三层全客户端壳层**：
  - **Tier A 原生 Hooks**（Antigravity / Claude Code）：完全无感自动读/写与 `/memoff` 前置零泄漏拦截；
  - **Tier B 极简 MCP**（Cursor / Codex / Windsurf / Cline / Claude Desktop）：零外部 SDK 依赖，仅 4 个元工具；
  - **Tier C 网页/无 MCP 客户端**（ChatGPT / Gemini Web / Claude Web）：防冲突 Custom Instructions 协议 + `mem export` / `mem ingest` 一键往返桥接。

## 架构总览

```mermaid
flowchart LR
    A["多端壳层<br/>Hooks · MCP · Web CLI"] --> B["@project-memory/core<br/>0-Token 本地引擎"]
    B --> C["6 分区硬预算<br/>≤1200t + 冷归档"]
    B --> D["/memoff 门控<br/>读静默 · 写保留"]
    B --> E["跨项目切片路由<br/>+ 防冲突信封"]
```

---

## 核心设计亮点

### 1. 极致省 Token 的 `MEMORY.md` 六分区硬预算模型

每个项目根目录自动维护 `MEMORY.md`，首次创建即写入本机 `.git/info/exclude`（**零污染 Git 工作区**），随时可通过 `mem git-mode tracked` 切换为团队共享入库。单文件默认总预算 **≤ 1,200 tokens**，语义更新仅提交极简增量 JSON Patch（~80 tokens），绝不重写全文：

| 分区 | 预算上限 | 机制说明 |
| :--- | :---: | :--- |
| `Active Focus` | `≤180t` | 覆写式目标、当前状态与阻塞项 |
| `Project Map` | `≤280t` | **本地 0-Token 自动生成**紧凑目录树，自动忽略 `node_modules/.git/dist`，指纹不变不重写 |
| `Decisions & Pitfalls` | `≤300t` | 短 ID（`D1/P1/C1`）支持取代去重，上限 12 条，超限入冷库 |
| `Next Steps` | `≤140t` | 最多 6 条待办，完成后自动移除 |
| `Rolling Sessions` | `≤180t` | **仅保留最近 5 条单行摘要**，第 6 条起自动归档至 `~/.project-memory/archives/<project-id>/YYYY-MM.md` |
| `Linked Projects` | `≤120t` | 仅存单行 L0 指纹 + 绝对路径（约 15 tokens/项） |

### 2. 对话结束自动更新：双轨混合（`deterministic` / `hybrid` / `llm`）

- **Track 1（0-Token 必跑）**：对话结束时本地秒级刷新结构树、Git 分支、改动文件清单、会话 JSONL 启发式摘要，并同步本机注册表。
- **Track 2（按需配置）**：
  - `hybrid`（默认，零外部 API 依赖）：仅在发生实质性代码改动且本轮尚未 `memory_commit` 时，请求当前 Agent 补交一次极简 Patch（内置 `continuationActive` / `stop_hook_active` 防死循环守卫）。
  - `llm`（零主对话 Token）：配置本地 Ollama 或任意 OpenAI-compatible 廉价小模型，在 `Stop` 后通过独立后台子进程静默蒸馏。
  - `deterministic`：纯本地 0-Token 模式。

### 3. `/memoff`：真正 0 Token 泄漏的“读静默、写保留”

- 读取钩子挂载在 **`PreInvocation`**（Antigravity）与 **`UserPromptSubmit`**（Claude Code），在模型看到任何记忆**之前**识别独立指令 `/memoff`：
  - 首轮检测到 `/memoff` → 跳过记忆注入（**0 Token 泄漏**），同时标记 `readSuppressed=true, writeEnabled=true`；
  - 对话结束触发 `Stop` → 依然照常更新并写入 `MEMORY.md`；
  - 对话中途若想恢复读取，输入 `/memon` 即可。

### 4. 无项目对话智能归类

- **Git 仓库** → `<repoRoot>/MEMORY.md`
- **普通独立文件夹** → `<cwd>/MEMORY.md`（视作完整项目节点）
- **系统根 / 家目录 / 桌面 / 无 `cwd` 的纯聊天客户端** → 自动路由至 `~/.project-memory/general/MEMORY.md`，统一纳入注册表与跨项目关联。

### 5. 跨项目关联：0-Token 本地注册表 + 按节切片路由

- 所有项目更新时自动同步单行指纹至 `~/.project-memory/registry.json`，并自动发现同父目录兄弟项目及本地依赖项目，也可通过 `mem link <path>` 手动双向绑定。
- 对话时本地引擎用 **0-Token 关键词/项目名匹配**分析用户输入：未提及外部项目消耗 **0 Token**；提及关联项目时直接切片抽取目标 `MEMORY.md` 命中的 **1~2 个小节**（如 `decisions` + `focus`，上限 350 tokens），省下 **80%+ Token**。

### 6. 与 ChatGPT 等客户端长期记忆零冲突

- 每次注入或导出均包裹权威信封 `<project-memory authority="workspace-ssot" conflict-policy="override-client-memory-for-project-facts">`。
- 明确作用域边界：**客户端自带长期记忆只管个人跨项目偏好；`MEMORY.md` 是当前项目事实的唯一权威来源，禁止把项目细节复写进客户端全局记忆**。

---

## 安装规范

> [!TIP]
> 详细验收、故障排查与无损卸载步骤见 [docs/INSTALL.md](./docs/INSTALL.md)。

### 1. 构建与测试（Node >= 20）

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install
npm run build
npm test
```

### 2. 一键安装到本机 Agent 宿主（幂等、绝不覆盖原有 Hooks）

```bash
# 安装 Antigravity 原生插件（自动同步联接至 T3 Code 隔离实例）
node packages/cli/dist/bin.js install antigravity

# 无损合并 Claude Code Hooks（~/.claude/settings.json）与 Skills
node packages/cli/dist/bin.js install claude-code

# 无损合并 Codex Hooks（~/.codex/hooks.json）与 Skills
node packages/cli/dist/bin.js install codex

# 一键全部安装（可用 --no-t3 关闭 T3 Code 自动联接）
node packages/cli/dist/bin.js install all
```

可选注册全局命令与 MCP：

```bash
npm link -w @project-memory/cli
claude mcp add project-memory -- node "<Project_Memory绝对路径>/packages/cli/dist/bin.js" mcp
codex mcp add project-memory -- node "<Project_Memory绝对路径>/packages/cli/dist/bin.js" mcp
```

---

## 日常常用命令

```bash
# 初始化 / 刷新当前项目 MEMORY.md（默认写入 .git/info/exclude 零污染）
mem init
mem status
mem read

# 手动提交极简增量 Patch
mem commit --json '{
  "focus": {"goal": "完成鉴权改造", "status": "implementing"},
  "addDecisions": [{"kind": "decision", "text": "统一使用 JWT RS256"}],
  "sessionSummary": "完成 token 签名模块"
}'

# 跨项目关联与按节切片读取
mem link ../Project_criterion
mem fetch-link Project_criterion --sections focus,decisions

# 切换 Git 追踪模式（默认 local-exclude，可切 tracked 随仓库提交）
mem git-mode tracked

# 切换蒸馏模式（deterministic | hybrid | llm）
mem config --distill deterministic

# ChatGPT / Gemini Web 导出防冲突启动包 & 回写增量 Patch
mem export --client chatgpt --clipboard
mem ingest --file ./patch.txt
```

---

## 面向 Project_Criterion 的融合设计

本项目在包结构、TypeScript 编译基线、无外部 SDK MCP 协议与 `HostAdapter` 契约上与 `Project_Criterion` 完全同构，并在 `@project-memory/core` 内置了 `createCriterionMemoryBridge()`，可零冲突并行运行，未来也可直接作为 `memory` 扩展域并入 `Project_Criterion`。详见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

---

## 文档导航

- 架构设计与 Criterion 融合路线：[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- 完整安装、验收与无损卸载规范：[docs/INSTALL.md](./docs/INSTALL.md)
- ChatGPT / Claude / Gemini / Cursor / Codex 全客户端接入与防冲突手册：[docs/CLIENT_PROTOCOLS.md](./docs/CLIENT_PROTOCOLS.md)
- 拓展到其它 AI 客户端的标准化 Prompt 规范：[docs/AGENT_ADAPTATION_PROMPT.md](./docs/AGENT_ADAPTATION_PROMPT.md)
- 开源协议：[MIT License](./LICENSE)
