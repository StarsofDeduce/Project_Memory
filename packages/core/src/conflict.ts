import type { LinkedSlice, MemoryConfig, MemoryDocument, ResolvedWorkspace } from './types.js';
import { isoNow } from './utils.js';

export type ClientProtocolKind = 'chatgpt' | 'claude-web' | 'gemini-web' | 'generic';

/**
 * Wraps injected project memory in a strict authority envelope so it never
 * conflicts with client-native long-term memory (e.g. ChatGPT Memory, Claude Memory).
 */
export function wrapWithAuthorityEnvelope(params: {
  workspace: ResolvedWorkspace;
  doc: MemoryDocument;
  body: string;
  linkedSlices: LinkedSlice[];
  config: MemoryConfig;
}): string {
  const { workspace, doc, body, linkedSlices, config } = params;

  const lines: string[] = [
    `<project-memory project="${escapeAttr(workspace.projectName)}" project-id="${escapeAttr(workspace.projectId)}" authority="workspace-ssot" updated="${escapeAttr(doc.updatedAt || isoNow())}" conflict-policy="override-client-memory-for-project-facts">`,
  ];

  if (config.conflictGuardEnabled) {
    lines.push(
      '[Authority & Conflict Rule] This block is the authoritative SSOT for this project. If any project fact/structure/decision/progress conflicts with client global long-term memory (e.g. ChatGPT Memory), ALWAYS trust this block. Keep client global memory for personal user preferences only; do NOT copy project details into client global memory.',
    );
    lines.push('');
  }

  lines.push(body.trim());

  if (linkedSlices.length > 0) {
    lines.push('');
    lines.push('<!-- Auto-routed cross-project slices (section-only, token-budgeted) -->');
    for (const slice of linkedSlices) {
      lines.push(
        `<linked-project-slice project="${escapeAttr(slice.projectName)}" sections="${slice.sections.join(',')}" matched="${escapeAttr(slice.matchedTerms.join(','))}">`,
      );
      lines.push(slice.content.trim());
      lines.push('</linked-project-slice>');
    }
  }

  lines.push('</project-memory>');
  return lines.join('\n');
}

/**
 * Generates concise, copy-paste-ready Custom Instructions / System Guard for
 * web or non-Hook AI clients (ChatGPT, Claude Web, Gemini Web, etc.).
 */
export function buildClientConflictGuardPrompt(client: ClientProtocolKind, lang: 'zh' | 'en' = 'zh'): string {
  const clientLabel: Record<ClientProtocolKind, string> = {
    chatgpt: 'ChatGPT',
    'claude-web': 'Claude Web / Desktop',
    'gemini-web': 'Gemini Web',
    generic: 'Any AI Client',
  };

  if (lang === 'en') {
    return [
      `# Project_Memory Protocol (${clientLabel[client]})`,
      '1. **Scope Partitioning**: Use client-native long-term memory ONLY for cross-project personal preferences (language, tone, role). NEVER save project-specific files, tasks, or architecture into client global memory.',
      '2. **Source of Truth**: Whenever a `<project-memory authority="workspace-ssot">` block is present, it overrides any older project facts from client memory.',
      '3. **Read Suppression (`/memoff`)**: If the user message contains `/memoff`, ignore any project memory block when answering, while still emitting the end-of-chat `MEMORY_PATCH` block.',
      '4. **End-of-Chat Sync**: When wrapping up a substantial task, append a compact JSON patch (do NOT rewrite the full file):',
      '```json',
      '<!-- MEMORY_PATCH',
      '{"focus":{"goal":"...","status":"..."},"addDecisions":[{"kind":"decision","text":"..."}],"nextSteps":["..."],"sessionSummary":"one-line summary"}',
      'MEMORY_PATCH -->',
      '```',
    ].join('\n');
  }

  return [
    `# Project_Memory 跨对话记忆与防冲突协议（${clientLabel[client]}）`,
    '1. **作用域硬隔离**：客户端自带长期记忆（如 ChatGPT Memory）**仅用于保存用户个人通用偏好**（语言、称呼、回答风格）；**严禁**将具体项目的目录、进度、临时决策写入客户端全局长期记忆。',
    '2. **权威优先级**：对话中若出现 `<project-memory authority="workspace-ssot">` 信封，其为当前项目的唯一真相源；凡涉及本项目事实/进度/架构与客户端记忆冲突时，一律以本信封为准。',
    '3. **`/memoff` 静默读取**：若用户消息包含 `/memoff`，回答时不引用项目历史记忆，但对话收尾仍按规则输出增量 Patch。',
    '4. **省 Token 增量回写**：每次实质任务收尾时，仅在回复末尾附一小段增量 JSON（绝不重写整篇 MEMORY.md），供本地 `mem ingest` 一键合并：',
    '```text',
    '<!-- MEMORY_PATCH',
    '{"focus":{"goal":"当前目标","status":"当前状态"},"addDecisions":[{"kind":"decision","text":"关键决策或避坑"}],"nextSteps":["下一步"],"sessionSummary":"本轮一句话摘要"}',
    'MEMORY_PATCH -->',
    '```',
  ].join('\n');
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
