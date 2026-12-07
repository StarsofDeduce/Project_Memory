import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedWorkspace, SessionMemoryState } from './types.js';
import { atomicWriteFile, getMemoryHome, hashId, readJsonSafe, uniqueStrings } from './utils.js';

export function getSessionStatePath(sessionId: string, projectId: string): string {
  const key = hashId(`${sessionId}::${projectId}`, 16);
  return path.join(getMemoryHome(), 'sessions', `${key}.json`);
}

export function loadSessionState(
  sessionId: string,
  workspace: ResolvedWorkspace,
): SessionMemoryState {
  const filePath = getSessionStatePath(sessionId, workspace.projectId);
  const existing = readJsonSafe<SessionMemoryState>(filePath);
  if (existing && existing.sessionId === sessionId) {
    return {
      ...existing,
      injectedLinkedSlices: existing.injectedLinkedSlices ?? [],
      editedFiles: existing.editedFiles ?? [],
      commandsRun: existing.commandsRun ?? [],
      userPrompts: existing.userPrompts ?? [],
      writeEnabled: existing.writeEnabled !== false,
    };
  }
  const now = Date.now();
  return {
    sessionId,
    projectId: workspace.projectId,
    memoryPath: workspace.memoryPath,
    createdAt: now,
    updatedAt: now,
    readSuppressed: false,
    writeEnabled: true,
    memoryInjected: false,
    injectedLinkedSlices: [],
    editedFiles: [],
    commandsRun: [],
    userPrompts: [],
    committedInTurn: false,
    stopPromptCount: 0,
  };
}

export function saveSessionState(state: SessionMemoryState): void {
  state.updatedAt = Date.now();
  state.editedFiles = uniqueStrings(state.editedFiles).slice(-30);
  state.commandsRun = uniqueStrings(state.commandsRun).slice(-20);
  state.userPrompts = state.userPrompts.slice(-15);
  const filePath = getSessionStatePath(state.sessionId, state.projectId);
  atomicWriteFile(filePath, JSON.stringify(state, null, 2));
}

export function pruneStaleSessions(maxAgeMs = 7 * 24 * 60 * 60 * 1000): number {
  const dir = path.join(getMemoryHome(), 'sessions');
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  const cutoff = Date.now() - maxAgeMs;
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const full = path.join(dir, file);
      try {
        const stat = fs.statSync(full);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed += 1;
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore
  }
  return removed;
}

export function checkHookReentrancy(maxDepth: number): {
  isLoop: boolean;
  depth: number;
} {
  const raw = Number(process.env.PROJECT_MEMORY_HOOK_DEPTH ?? '0');
  const depth = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  return {
    isLoop: depth >= maxDepth,
    depth,
  };
}
