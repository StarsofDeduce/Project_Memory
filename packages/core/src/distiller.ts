import { spawn } from 'node:child_process';
import type { MemoryConfig, MemoryDocument, MemoryPatch, TranscriptInsights } from './types.js';

/**
 * Extracts a structured MemoryPatch from a `<!-- MEMORY_PATCH ... MEMORY_PATCH -->`
 * block or raw JSON string (used by `mem ingest` and LLM distill responses).
 */
export function parseMemoryPatchFromText(text: string): MemoryPatch | null {
  if (!text || !text.trim()) return null;

  const markerMatch = text.match(/<!--\s*MEMORY_PATCH\s*([\s\S]*?)\s*MEMORY_PATCH\s*-->/i);
  const candidate = markerMatch?.[1]?.trim() ?? extractFirstJsonObject(text);
  if (!candidate) return null;

  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return sanitizeMemoryPatch(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

function extractFirstJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return text.slice(start, end + 1).trim();
  }
  return null;
}

export function sanitizeMemoryPatch(raw: Record<string, unknown>): MemoryPatch {
  const patch: MemoryPatch = {};

  if (typeof raw.oneLiner === 'string' && raw.oneLiner.trim()) {
    patch.oneLiner = raw.oneLiner.trim();
  }
  if (Array.isArray(raw.tags)) {
    patch.tags = raw.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  }
  if (raw.focus && typeof raw.focus === 'object' && !Array.isArray(raw.focus)) {
    const f = raw.focus as Record<string, unknown>;
    patch.focus = {
      goal: typeof f.goal === 'string' ? f.goal : undefined,
      status: typeof f.status === 'string' ? f.status : undefined,
      blockers: Array.isArray(f.blockers)
        ? f.blockers.filter((b): b is string => typeof b === 'string')
        : undefined,
    };
  }
  if (Array.isArray(raw.addDecisions)) {
    const valid = [];
    for (const item of raw.addDecisions) {
      if (typeof item === 'string' && item.trim()) {
        valid.push({ kind: 'decision' as const, text: item.trim() });
      } else if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
        const obj = item as Record<string, unknown>;
        const rawKind = obj.kind;
        const kind: 'decision' | 'pitfall' | 'constraint' =
          rawKind === 'pitfall' || rawKind === 'constraint' || rawKind === 'decision'
            ? rawKind
            : 'decision';
        valid.push({
          id: typeof obj.id === 'string' ? obj.id : undefined,
          kind,
          text: String(obj.text).trim(),
          supersedesId: typeof obj.supersedesId === 'string' ? obj.supersedesId : undefined,
        });
      }
    }
    if (valid.length > 0) patch.addDecisions = valid;
  }
  if (Array.isArray(raw.removeDecisionIds)) {
    patch.removeDecisionIds = raw.removeDecisionIds.filter((s): s is string => typeof s === 'string');
  }
  if (Array.isArray(raw.nextSteps)) {
    patch.nextSteps = raw.nextSteps.filter((s): s is string => typeof s === 'string');
  }
  if (Array.isArray(raw.addNextSteps)) {
    patch.addNextSteps = raw.addNextSteps.filter((s): s is string => typeof s === 'string');
  }
  if (Array.isArray(raw.completeNextSteps)) {
    patch.completeNextSteps = raw.completeNextSteps.filter((s): s is string => typeof s === 'string');
  }
  if (typeof raw.sessionSummary === 'string' && raw.sessionSummary.trim()) {
    patch.sessionSummary = raw.sessionSummary.trim();
  }
  if (Array.isArray(raw.touchedFiles)) {
    patch.touchedFiles = raw.touchedFiles.filter((s): s is string => typeof s === 'string');
  }

  return patch;
}

/**
 * Calls a lightweight external/local OpenAI-compatible or Ollama LLM endpoint
 * to distill session insights into a compact MemoryPatch JSON (zero main-agent tokens).
 */
export async function distillViaSmallLlm(params: {
  doc: MemoryDocument;
  insights: TranscriptInsights;
  config: MemoryConfig;
}): Promise<MemoryPatch | null> {
  const { doc, insights, config } = params;
  if (!config.llm.enabled && config.distillMode !== 'llm') {
    return null;
  }

  const endpoint =
    config.llm.provider === 'ollama'
      ? `${config.llm.baseUrl.replace(/\/+$/, '')}/api/chat`
      : `${config.llm.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const apiKey = process.env[config.llm.apiKeyEnv]?.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const systemPrompt =
    'You are a token-efficient project memory distiller. Return ONLY a strict JSON object matching MemoryPatch schema: {"focus":{"goal?":"...","status?":"..."},"addDecisions":[{"kind":"decision|pitfall|constraint","text":"<=160 chars"}],"nextSteps":["..."],"sessionSummary":"<=140 chars one-line summary"}. Omit unchanged fields. Never include markdown prose outside JSON.';

  const userPayload = JSON.stringify({
    projectName: doc.projectName,
    currentGoal: doc.focus.goal,
    currentStatus: doc.focus.status,
    recentUserMessages: insights.userMessages,
    lastAssistantSnippet: insights.lastAssistantSnippet,
    touchedFiles: insights.mentionedFiles,
  }).slice(0, config.llm.maxInputChars);

  const body =
    config.llm.provider === 'ollama'
      ? {
          model: config.llm.model,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload },
          ],
        }
      : {
          model: config.llm.model,
          temperature: 0.1,
          max_tokens: 350,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload },
          ],
        };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;

    let content = '';
    if (config.llm.provider === 'ollama') {
      const msg = data.message as Record<string, unknown> | undefined;
      content = typeof msg?.content === 'string' ? msg.content : '';
    } else {
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const first = choices[0] as Record<string, unknown> | undefined;
      const msg = first?.message as Record<string, unknown> | undefined;
      content = typeof msg?.content === 'string' ? msg.content : '';
    }

    return parseMemoryPatchFromText(content);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Spawns a detached background CLI worker for silent LLM distillation so Stop hooks
 * finish immediately with 0 latency and 0 main-agent token cost.
 */
export function spawnBackgroundDistiller(params: {
  cliEntryPath: string;
  cwd: string;
  transcriptPath?: string;
}): boolean {
  try {
    const args = [params.cliEntryPath, 'distill-bg', '--cwd', params.cwd];
    if (params.transcriptPath) {
      args.push('--transcript', params.transcriptPath);
    }
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        PROJECT_MEMORY_HOOK_DEPTH: String(Number(process.env.PROJECT_MEMORY_HOOK_DEPTH ?? '0') + 1),
      },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
