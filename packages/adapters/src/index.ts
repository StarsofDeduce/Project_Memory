import type { HostAdapter } from './types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter } from './codex.js';

export * from './types.js';
export * from './antigravity.js';
export * from './claude-code.js';
export * from './codex.js';
export * from './web-clients.js';

const ADAPTERS: Record<string, HostAdapter> = {
  antigravity: antigravityAdapter,
  'claude-code': claudeCodeAdapter,
  codex: codexAdapter,
};

export function getHostAdapter(name: string): HostAdapter | null {
  return ADAPTERS[name.toLowerCase()] ?? null;
}
