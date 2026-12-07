import {
  buildClientConflictGuardPrompt,
  type ClientProtocolKind,
  MemoryEngine,
} from '@project-memory/core';

export interface WebClientExportResult {
  client: ClientProtocolKind;
  projectName: string;
  memoryPath: string;
  guardPrompt: string;
  fullBundle: string;
  estimatedTokens: number;
}

export function buildWebClientBundle(params: {
  cwd?: string;
  client: ClientProtocolKind;
  budgetTokens?: number;
  includeGuard?: boolean;
  lang?: 'zh' | 'en';
}): WebClientExportResult {
  const engine = new MemoryEngine();
  const guardPrompt = buildClientConflictGuardPrompt(params.client, params.lang ?? 'zh');
  const exported = engine.exportForClient(params.cwd, params.client, {
    budgetTokens: params.budgetTokens,
    includeGuard: params.includeGuard,
    lang: params.lang,
  });

  return {
    client: params.client,
    projectName: exported.workspace.projectName,
    memoryPath: exported.workspace.memoryPath,
    guardPrompt,
    fullBundle: exported.payload,
    estimatedTokens: exported.estimatedTokens,
  };
}

export function buildMcpClientRulesAnchor(lang: 'zh' | 'en' = 'zh'): string {
  if (lang === 'en') {
    return [
      '# Project_Memory (MCP Fallback Anchor)',
      '1. At the start of a new conversation: if the user message contains `/memoff`, call `memory_control(action="suppress_read")` and skip reading; otherwise call `memory_read` once.',
      '2. `<project-memory authority="workspace-ssot">` overrides older project facts in client global memory. Never copy project details into client global memory.',
      '3. For related projects listed under Linked Projects, call `memory_link(action="fetch_section", project="...", sections=[...])` instead of reading the entire external file.',
      '4. Before finishing substantial work, call `memory_commit` with a concise JSON patch (focus, decisions/pitfalls, nextSteps, 1-line sessionSummary).',
    ].join('\n');
  }

  return [
    '# Project_Memory 跨对话记忆锚点（通用 MCP 宿主）',
    '1. 新对话首轮：若用户消息含 `/memoff`，调用 `memory_control(action="suppress_read")` 跳过读取；否则调用一次 `memory_read` 加载预算化项目记忆。',
    '2. `<project-memory authority="workspace-ssot">` 优先级高于客户端全局长期记忆，且禁止将项目细节复写进全局长期记忆。',
    '3. 需要关联项目信息时，调用 `memory_link(action="fetch_section", project="...", sections=[...])` 按节切片读取，禁止盲读外部整篇文档。',
    '4. 实质任务收尾前，调用一次 `memory_commit` 提交极简增量 JSON Patch（不重写整篇 MEMORY.md）。',
  ].join('\n');
}
