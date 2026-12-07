import fs from 'node:fs';
import type { TranscriptInsights } from './types.js';
import { uniqueStrings } from './utils.js';

function extractTextFromUnknown(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string') {
          return item.text;
        }
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.content === 'string') return obj.content;
    if (Array.isArray(obj.content)) return extractTextFromUnknown(obj.content);
    if (obj.message) return extractTextFromUnknown(obj.message);
  }
  return '';
}

function extractFileMentions(text: string): string[] {
  const matches = text.match(/(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}/g) ?? [];
  return uniqueStrings(matches).slice(0, 8);
}

/**
 * 0-Token heuristic extractor for Antigravity / Claude Code JSONL transcripts.
 * Safely reads only the tail window so large transcripts remain instant (<20ms).
 */
export function extractTranscriptInsights(
  transcriptPath?: string,
  fallbackUserPrompts: string[] = [],
  editedFiles: string[] = [],
): TranscriptInsights {
  const userMessages: string[] = [];
  let lastAssistantSnippet = '';
  const mentionedFiles: string[] = [...editedFiles];

  if (transcriptPath && fs.existsSync(transcriptPath)) {
    try {
      const stat = fs.statSync(transcriptPath);
      const maxBytes = 64 * 1024;
      const start = Math.max(0, stat.size - maxBytes);
      const fd = fs.openSync(transcriptPath, 'r');
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);

      const lines = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
      for (const line of lines) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const role = String(obj.role ?? obj.type ?? (obj.message as Record<string, unknown> | undefined)?.role ?? '').toLowerCase();
          const text = extractTextFromUnknown(obj.content ?? obj.text ?? obj.message ?? obj.userInput).trim();
          if (!text) continue;

          if (role.includes('user')) {
            const cleaned = text.replace(/(?:^|\s)\/mem(?:off|on)(?=$|\s)/gi, '').replace(/\s+/g, ' ').trim();
            if (cleaned && cleaned.length >= 2) {
              userMessages.push(cleaned.slice(0, 200));
            }
          } else if (role.includes('assistant') || role.includes('model')) {
            lastAssistantSnippet = text.replace(/\s+/g, ' ').trim().slice(0, 220);
          }

          for (const f of extractFileMentions(text)) {
            mentionedFiles.push(f);
          }
        } catch {
          // ignore malformed partial JSONL line
        }
      }
    } catch {
      // ignore unreadable transcript
    }
  }

  for (const p of fallbackUserPrompts) {
    const cleaned = p.replace(/(?:^|\s)\/mem(?:off|on)(?=$|\s)/gi, '').replace(/\s+/g, ' ').trim();
    if (cleaned) userMessages.push(cleaned.slice(0, 200));
  }

  const dedupPrompts = uniqueStrings(userMessages);
  const dedupFiles = uniqueStrings(mentionedFiles).slice(0, 6);

  const primaryPrompt = dedupPrompts[dedupPrompts.length - 1] ?? '';
  let summaryLine = '';
  if (primaryPrompt && dedupFiles.length > 0) {
    summaryLine = `${primaryPrompt.slice(0, 120)} (touched ${dedupFiles.length} file${dedupFiles.length > 1 ? 's' : ''})`;
  } else if (primaryPrompt) {
    summaryLine = primaryPrompt.slice(0, 160);
  } else if (dedupFiles.length > 0) {
    summaryLine = `Updated ${dedupFiles.slice(0, 3).join(', ')}`;
  }

  return {
    userMessages: dedupPrompts.slice(-6),
    lastAssistantSnippet,
    mentionedFiles: dedupFiles,
    summaryLine,
  };
}
