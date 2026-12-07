import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MemoryEvent, MemoryEventKind, MemoryOutcome } from '@project-memory/core';
import {
  quotePosixPath,
  type FormattedHookOutput,
  type HostAdapter,
  type InstallOptions,
  type InstallResult,
} from './types.js';

interface ClaudeCodeStdin {
  session_id?: string;
  cwd?: string;
  transcript_path?: string;
  hook_event_name?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  stop_hook_active?: boolean;
}

function mapClaudeEvent(raw: string): MemoryEventKind {
  switch (raw.toLowerCase()) {
    case 'sessionstart':
    case 'session_start':
    case 'session-start':
      return 'session_start';
    case 'userpromptsubmit':
    case 'user_prompt_submit':
    case 'user-prompt-submit':
    case 'user_prompt':
      return 'user_prompt';
    case 'posttooluse':
    case 'post_tool_use':
    case 'post-tool-use':
      return 'post_tool_use';
    case 'stop':
      return 'stop';
    default:
      return 'manual_sync';
  }
}

function extractCommand(input?: Record<string, unknown>): string | undefined {
  if (!input) return undefined;
  const cmd = input.command ?? input.cmd;
  return typeof cmd === 'string' ? cmd : undefined;
}

function extractPaths(input?: Record<string, unknown>): string[] | undefined {
  if (!input) return undefined;
  const paths: string[] = [];
  for (const key of ['file_path', 'path', 'notebook_path']) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) {
      paths.push(val.trim());
    }
  }
  return paths.length > 0 ? paths : undefined;
}

export const claudeCodeAdapter: HostAdapter = {
  name: 'claude-code',

  normalizeEvent(eventArg: string, stdinRaw: string): MemoryEvent {
    let payload: ClaudeCodeStdin = {};
    if (stdinRaw.trim()) {
      try {
        payload = JSON.parse(stdinRaw) as ClaudeCodeStdin;
      } catch {
        payload = {};
      }
    }

    const cwd = payload.cwd ?? process.cwd();
    const event = mapClaudeEvent(payload.hook_event_name ?? eventArg);

    return {
      host: 'claude-code',
      event,
      cwd,
      sessionId: payload.session_id ?? `claude:${cwd}`,
      userPrompt: payload.prompt,
      transcriptPath: payload.transcript_path,
      toolName: payload.tool_name,
      toolArgs: payload.tool_input,
      command: extractCommand(payload.tool_input),
      filePaths: extractPaths(payload.tool_input),
      continuationActive: Boolean(payload.stop_hook_active),
      raw: payload,
    };
  },

  formatOutput(event: MemoryEvent, outcome: MemoryOutcome): FormattedHookOutput {
    if (event.event === 'user_prompt') {
      if (outcome.action === 'inject' && outcome.injectedContext) {
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'UserPromptSubmit',
              additionalContext: outcome.injectedContext,
            },
          }),
          exitCode: 0,
        };
      }
      return { stdout: '{}', exitCode: 0 };
    }

    if (event.event === 'stop') {
      if (outcome.action === 'continue_for_commit' && outcome.continueReason) {
        return {
          stdout: JSON.stringify({
            decision: 'block',
            reason: outcome.continueReason,
          }),
          exitCode: 0,
        };
      }
      return { stdout: '{}', exitCode: 0 };
    }

    return { stdout: '{}', exitCode: 0 };
  },
};

const HOOK_MARKER = 'hook claude-code';
const PKG_MARKER = 'Project_Memory';

function isOurHookGroup(group: unknown): boolean {
  if (!group || typeof group !== 'object') return false;
  const hooks = (group as { hooks?: unknown[] }).hooks;
  if (!Array.isArray(hooks)) return false;
  return hooks.some((h) => {
    if (!h || typeof h !== 'object') return false;
    const cmd = (h as { command?: unknown }).command;
    return (
      typeof cmd === 'string' &&
      cmd.includes(HOOK_MARKER) &&
      (cmd.includes('project-memory') || cmd.includes(PKG_MARKER) || cmd.includes('#project-memory'))
    );
  });
}

function copyDirectoryRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function getClaudeBaseDir(customDir?: string): string {
  return customDir ? path.resolve(customDir) : path.join(os.homedir(), '.claude');
}

export function installClaudeCode(options: InstallOptions): InstallResult {
  const claudeDir = getClaudeBaseDir(options.targetDir);
  const settingsPath = path.join(claudeDir, 'settings.json');
  const cliPosix = quotePosixPath(path.resolve(options.cliEntryPath));
  const installedPaths: string[] = [];

  fs.mkdirSync(claudeDir, { recursive: true });

  let settings: Record<string, unknown> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    } catch {
      settings = {};
    }
  }

  const hooks = (
    settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {}
  ) as Record<string, unknown[]>;

  const desired: Record<string, { matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }> = {
    UserPromptSubmit: {
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook claude-code user-prompt-submit #project-memory`,
          timeout: 10,
        },
      ],
    },
    PostToolUse: {
      matcher: '.*',
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook claude-code post-tool-use #project-memory`,
          timeout: 5,
        },
      ],
    },
    Stop: {
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook claude-code stop #project-memory`,
          timeout: 15,
        },
      ],
    },
  };

  for (const [eventKey, group] of Object.entries(desired)) {
    const existingList = Array.isArray(hooks[eventKey]) ? hooks[eventKey]! : [];
    const preserved = existingList.filter((item) => !isOurHookGroup(item));
    preserved.push(group);
    hooks[eventKey] = preserved;
  }

  settings.hooks = hooks;
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  installedPaths.push(settingsPath);

  if (options.skillsSourceDir && fs.existsSync(options.skillsSourceDir)) {
    const skillsDir = path.join(claudeDir, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
    for (const entry of fs.readdirSync(options.skillsSourceDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dest = path.join(skillsDir, entry.name);
      copyDirectoryRecursive(path.join(options.skillsSourceDir, entry.name), dest);
      installedPaths.push(dest);
    }
  }

  return {
    host: 'claude-code',
    installedPaths,
    notes: [
      `Merged Project_Memory hooks losslessly into ${settingsPath}`,
      `Optional MCP registration: claude mcp add project-memory -- node "${cliPosix}" mcp`,
    ],
  };
}

export function uninstallClaudeCode(customDir?: string): { removed: boolean; settingsPath: string } {
  const claudeDir = getClaudeBaseDir(customDir);
  const settingsPath = path.join(claudeDir, 'settings.json');
  let changed = false;

  if (fs.existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
      if (settings.hooks && typeof settings.hooks === 'object') {
        const hooks = settings.hooks as Record<string, unknown[]>;
        for (const key of Object.keys(hooks)) {
          const list = hooks[key];
          if (!Array.isArray(list)) continue;
          const next = list.filter((item) => !isOurHookGroup(item));
          if (next.length !== list.length) {
            changed = true;
            if (next.length === 0) {
              delete hooks[key];
            } else {
              hooks[key] = next;
            }
          }
        }
        fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
      }
    } catch {
      // ignore malformed settings
    }
  }

  for (const skillName of ['memory-distill', 'memory-cross-project']) {
    const skillPath = path.join(claudeDir, 'skills', skillName);
    if (fs.existsSync(skillPath)) {
      fs.rmSync(skillPath, { recursive: true, force: true });
      changed = true;
    }
  }

  return { removed: changed, settingsPath };
}
