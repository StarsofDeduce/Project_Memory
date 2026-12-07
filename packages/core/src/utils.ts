import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getMemoryHome(): string {
  const custom = process.env.PROJECT_MEMORY_HOME?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.join(os.homedir(), '.project-memory');
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function atomicWriteFile(filePath: string, content: string): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function hashId(input: string, len = 12): string {
  return crypto.createHash('sha256').update(normalizeKeyPath(input)).digest('hex').slice(0, len);
}

export function normalizeKeyPath(input: string): string {
  const resolved = path.resolve(input);
  const posix = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

export function toDisplayPath(input: string): string {
  return path.resolve(input);
}

export function toPosixPath(input: string): string {
  return input.replace(/\\/g, '/');
}

/**
 * Fast, deterministic token estimation supporting both CJK and Latin text.
 * CJK chars roughly ~1.5 chars/token (conservative 0.7 tokens/char);
 * ASCII/Latin roughly ~4 chars/token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 0.75 + other / 3.8);
}

export function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokens(text) <= maxTokens) return text;
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = estimateTokens(line) + 1;
    if (used + cost > maxTokens - 6) {
      break;
    }
    kept.push(line);
    used += cost;
  }
  if (kept.length === 0) {
    const approxChars = Math.max(24, Math.floor(maxTokens * 2.4));
    return `${text.slice(0, approxChars).trimEnd()}…`;
  }
  kept.push('… (trimmed to token budget)');
  return kept.join('\n');
}

export function isoNow(): string {
  return new Date().toISOString();
}

export function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function parseMemDirective(prompt?: string): {
  directive?: 'memoff' | 'memon';
  cleanedPrompt: string;
} {
  if (!prompt || !prompt.trim()) {
    return { cleanedPrompt: '' };
  }
  const memoffRe = /(?:^|\s)\/memoff(?=$|\s)/i;
  const memonRe = /(?:^|\s)\/memon(?=$|\s)/i;

  if (memoffRe.test(prompt)) {
    return {
      directive: 'memoff',
      cleanedPrompt: prompt.replace(/(?:^|\s)\/memoff(?=$|\s)/gi, ' ').trim(),
    };
  }
  if (memonRe.test(prompt)) {
    return {
      directive: 'memon',
      cleanedPrompt: prompt.replace(/(?:^|\s)\/memon(?=$|\s)/gi, ' ').trim(),
    };
  }
  return { cleanedPrompt: prompt.trim() };
}
