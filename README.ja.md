<div align="center">

# Project_Memory

**セッション横断・極限省トークン・あらゆる AI クライアント対応のプロジェクト記憶エンジン**

<sub>自動コンテキスト継続 · 6 区画ハード予算制御 · `/memoff` 読込静音／書込維持 · 0-Token 横断スライス配信 · ChatGPT 競合防止</sub>

<p>
  <a href="./README.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
  &nbsp;·&nbsp;
  <strong>日本語</strong>
  &nbsp;·&nbsp;
  <a href="./README.fr.md">Français</a>
</p>

<p>
  <a href="#アーキテクチャ概要">アーキテクチャ</a>
  &nbsp;·&nbsp;
  <a href="#主な設計ハイライト">設計ハイライト</a>
  &nbsp;·&nbsp;
  <a href="#インストール">インストール</a>
  &nbsp;·&nbsp;
  <a href="#主な-cli-コマンド">CLI</a>
  &nbsp;·&nbsp;
  <a href="#ドキュメント">ドキュメント</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.x">
  <img src="https://img.shields.io/badge/Engine-0--Token%20Local%20Core-10b981?style=flat-square" alt="0-Token Local Core">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=flat-square" alt="MIT License"></a>
</p>

</div>

---

## なぜ Project_Memory か？

複数のチャットを行き来しながら AI Agent（Antigravity、Claude Code、Cursor、Codex、ChatGPT 等）で開発すると、次の 4 つの課題に直面します：

1. **新スレッドのたびに過去会話の参照や背景再説明が必要になる**；
2. **LLM に Markdown 記憶ファイルを直接読み書きさせると肥大化・全文書き換えで大量のトークンを消費する**；
3. **関連リポジトリ参照時に外部ファイルを丸ごと `read_file` して文脈予算を浪費する**；
4. **ChatGPT 等のグローバル長期記憶と現在のリポジトリ状態が衝突する**。

**Project_Memory は [Project_Criterion](https://github.com/StarsofDeduce/Project_Criterion) と同型の「軽量ローカルコア＋マルチシェル」構造を採用しています**：

- **0-Token ローカルコア（`@project-memory/core`）**：構成ツリー圧縮と指紋キャッシュ、Git 汚染ゼロ隔離、予算上限レンダリング、冷アーカイブ、`/memoff` ゲート、横断レジストリとセクション抽出をすべてローカル・0 トークンで高速処理。
- **3 階層クライアント対応**：
  - **Tier A ネイティブ Hooks**（Antigravity / Claude Code）：完全自動読込・書込および `/memoff` 前段ゼロ漏洩制御；
  - **Tier B 最小 Stdio MCP**（Cursor / Codex / Windsurf / Cline / Claude Desktop）：外部 SDK 依存ゼロ・4 メタツールのみ；
  - **Tier C Web / 非 MCP クライアント**（ChatGPT / Gemini Web / Claude Web）：競合防止指示プロトコル＋`mem export` / `mem ingest` 往復ブリッジ。

## アーキテクチャ概要

```mermaid
flowchart LR
    A["クライアント層<br/>Hooks · MCP · Web CLI"] --> B["@project-memory/core<br/>0-Token ローカル核"]
    B --> C["6 区画予算制御<br/>≤1200t + 冷保存"]
    B --> D["/memoff ゲート<br/>読込静音 · 書込維持"]
    B --> E["横断スライス配信<br/>+ 権威エンベロープ"]
```

---

## 主な設計ハイライト

### 1. 6 区画ハード予算モデル（既定 ≤ 1,200 tokens）

各プロジェクト直下に `MEMORY.md` を自動管理し、初回作成時に `.git/info/exclude` へ登録（**Git 作業ツリー汚染ゼロ**、`mem git-mode tracked` で共有切替可）。意味更新は最小 JSON Patch（約 80 tokens）のみを適用し、全文書き換えを排除します：

| 区画 | 予算上限 | 仕様 |
| :--- | :---: | :--- |
| `Active Focus` | `≤180t` | 上書き型の目標・進捗・ブロッカー |
| `Project Map` | `≤280t` | **0-Token 自動生成**コンパクト構成ツリー（指紋変化なし時は再書込スキップ） |
| `Decisions & Pitfalls` | `≤300t` | 短 ID（`D1/P1/C1`）による置換・重複排除（上限 12 件・超過分はアーカイブ） |
| `Next Steps` | `≤140t` | 最大 6 件の次手（完了項目を自動除去） |
| `Rolling Sessions` | `≤180t` | **直近 5 件の 1 行要約のみ保持**、6 件目以降は `~/.project-memory/archives/` へ自動退避 |
| `Linked Projects` | `≤120t` | L0 1 行指紋＋絶対パス（約 15 tokens/件） |

### 2. セッション終了時デュアルトラック自動更新（`deterministic` / `hybrid` / `llm`）

- **Track 1（常時 0-Token）**：終了時に構造ツリー・Git ブランチ・変更ファイル一覧・JSONL ヒューリスティック要約とレジストリを即座更新。
- **Track 2（選択式）**：`hybrid`（既定・実質変更時のみ最小 Patch 要求、ループ防止ガード内蔵）、`llm`（Ollama や安価な OpenAI 互換モデルでバックグラウンド蒸留）、`deterministic`（純ローカル 0-Token）。

### 3. `/memoff`：ゼロ漏洩の「読込静音・書込維持」

`PreInvocation`（Antigravity）／`UserPromptSubmit`（Claude Code）で記憶注入**前**に `/memoff` を検知し、読込トークンを 0 に抑えつつ `Stop` 時の記録更新は維持します（途中再開は `/memon`）。

### 4. 非プロジェクト会話のスマート振り分け

Git リポジトリは `<repoRoot>/MEMORY.md`、通常フォルダは `<cwd>/MEMORY.md`、ホーム／ルート／Web 会話は `~/.project-memory/general/MEMORY.md` へ自動集約します。

### 5. 0-Token プロジェクト横断スライス配信 & ChatGPT 競合隔離

- `~/.project-memory/registry.json` のキーワード照合により、関連プロジェクトに言及した場合のみ対象 `MEMORY.md` から **1〜2 セクション（≤ 350 tokens）** を抽出注入し、トークンを **80%+ 削減**。
- 注入・出力は `<project-memory authority="workspace-ssot" ...>` で包み、クライアントのグローバル記憶とプロジェクト事実の衝突を防止します。

---

## インストール

> [!TIP]
> 検証手順・トラブルシュート・無損アンインストールは [docs/INSTALL.md](./docs/INSTALL.md) を参照してください。

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install && npm run build && npm test

# 既存 Hooks を上書きせずに冪等導入（antigravity / claude-code / codex / all）
node packages/cli/dist/bin.js install all
```

---

## 主な CLI コマンド

```bash
mem init
mem status
mem read
mem link ../Project_criterion
mem fetch-link Project_criterion --sections focus,decisions
mem git-mode tracked
mem config --distill deterministic
mem export --client chatgpt --clipboard
mem ingest --file ./patch.txt
```

---

## ドキュメント

- アーキテクチャと `Project_Criterion` 統合設計（`createCriterionMemoryBridge()`）：[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- インストール・検証・アンインストール：[docs/INSTALL.md](./docs/INSTALL.md)
- 各クライアント接続と競合防止プロトコル：[docs/CLIENT_PROTOCOLS.md](./docs/CLIENT_PROTOCOLS.md)
- 新クライアント適応プロンプト：[docs/AGENT_ADAPTATION_PROMPT.md](./docs/AGENT_ADAPTATION_PROMPT.md)
- ライセンス：[MIT License](./LICENSE)
