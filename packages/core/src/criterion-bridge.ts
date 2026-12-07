import { MemoryEngine } from './engine.js';
import type { HostKind, MemoryEvent, MemoryEventKind, MemoryOutcome } from './types.js';

/**
 * Criterion-compatible event payload subset (mirrors `@criterion/core` CriterionEvent)
 * so Project_Memory can later plug directly into Project_Criterion as a domain/module
 * without duplicating host hook pipelines.
 */
export interface CriterionCompatibleEvent {
  host: string;
  event: string;
  cwd: string;
  sessionId: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  command?: string;
  filePaths?: string[];
  continuationActive?: boolean;
  userPrompt?: string;
  raw?: unknown;
}

export interface CriterionMemoryBridgeResult {
  domain: 'memory';
  action: 'allow' | 'nudge' | 'continue';
  injectedGuidance: string;
  continueReason?: string;
  outcome: MemoryOutcome;
}

function mapHost(rawHost: string): HostKind {
  if (rawHost === 'antigravity' || rawHost === 'claude-code' || rawHost === 'mcp' || rawHost === 'cli') {
    return rawHost;
  }
  return 'generic';
}

function mapEventKind(rawEvent: string): MemoryEventKind | null {
  switch (rawEvent) {
    case 'session_start':
      return 'session_start';
    case 'user_prompt':
    case 'pre_invocation':
    case 'user_prompt_submit':
      return 'user_prompt';
    case 'post_tool_use':
      return 'post_tool_use';
    case 'stop':
      return 'stop';
    case 'manual_check':
    case 'manual_sync':
      return 'manual_sync';
    default:
      return null;
  }
}

export function createCriterionMemoryBridge(cliEntryPath?: string) {
  const engine = new MemoryEngine({ cliEntryPath });

  return {
    id: 'project-memory',
    domain: 'memory' as const,
    engine,

    evaluateCriterionEvent(evt: CriterionCompatibleEvent): CriterionMemoryBridgeResult | null {
      const mapped = mapEventKind(evt.event);
      if (!mapped) return null;

      const rawObj = evt.raw && typeof evt.raw === 'object' ? (evt.raw as Record<string, unknown>) : undefined;
      const transcriptPath =
        typeof rawObj?.transcriptPath === 'string'
          ? rawObj.transcriptPath
          : typeof rawObj?.transcript_path === 'string'
            ? rawObj.transcript_path
            : undefined;

      const memEvent: MemoryEvent = {
        host: mapHost(evt.host),
        event: mapped,
        cwd: evt.cwd,
        sessionId: evt.sessionId,
        userPrompt: evt.userPrompt,
        transcriptPath,
        toolName: evt.toolName,
        toolArgs: evt.toolArgs,
        filePaths: evt.filePaths,
        command: evt.command,
        continuationActive: evt.continuationActive,
        raw: evt.raw,
      };

      const outcome = engine.handleEvent(memEvent);
      return {
        domain: 'memory',
        action:
          outcome.action === 'continue_for_commit'
            ? 'continue'
            : outcome.action === 'inject'
              ? 'nudge'
              : 'allow',
        injectedGuidance: outcome.injectedContext,
        continueReason: outcome.continueReason,
        outcome,
      };
    },
  };
}
