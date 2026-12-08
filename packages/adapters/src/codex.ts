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

interface CodexHookStdin {
  session_id?: string;
  sessionId?: string;
  thread_id?: string;
  cwd?: string;
  transcript_path?: string;
  transcriptPath?: string;
  hook_event_name?: string;
  hookEventName?: string;
  prompt?: string;
  userPrompt?: string;
  tool_name?: string;
  toolName?: string;
  tool_input?: Record<string, unknown>;
  toolInput?: Record<string, unknown>;
  stop_hook_active?: boolean;
  stopHookActive?: boolean;
}

function mapCodexEvent(raw: string): MemoryEventKind {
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
  const cmd = input.command ?? input.cmd ?? input.CommandLine;
  return typeof cmd === 'string' ? cmd : undefined;
}

function extractPaths(input?: Record<string, unknown>): string[] | undefined {
  if (!input) return undefined;
  const paths: string[] = [];
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'notebook_path']) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) {
      paths.push(val.trim());
    }
  }
  return paths.length > 0 ? paths : undefined;
}

export const codexAdapter: HostAdapter = {
  name: 'codex',

  normalizeEvent(eventArg: string, stdinRaw: string): MemoryEvent {
    let payload: CodexHookStdin = {};
    if (stdinRaw.trim()) {
      try {
        payload = JSON.parse(stdinRaw) as CodexHookStdin;
      } catch {
        payload = {};
      }
    }

    const cwd = payload.cwd ?? process.cwd();
    const event = mapCodexEvent(payload.hook_event_name ?? payload.hookEventName ?? eventArg);
    const toolInput = payload.tool_input ?? payload.toolInput;

    return {
      host: 'codex',
      event,
      cwd,
      sessionId: payload.session_id ?? payload.sessionId ?? payload.thread_id ?? `codex:${cwd}`,
      userPrompt: payload.prompt ?? payload.userPrompt,
      transcriptPath: payload.transcript_path ?? payload.transcriptPath,
      toolName: payload.tool_name ?? payload.toolName,
      toolArgs: toolInput,
      command: extractCommand(toolInput),
      filePaths: extractPaths(toolInput),
      continuationActive: Boolean(payload.stop_hook_active ?? payload.stopHookActive),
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

const HOOK_MARKER = 'hook codex';
const PKG_MARKER = 'Project_Memory';

function isOurCodexHookGroup(group: unknown): boolean {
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

export function getCodexBaseDir(customDir?: string): string {
  if (customDir) return path.resolve(customDir);
  if (process.env.CODEX_HOME?.trim()) return path.resolve(process.env.CODEX_HOME.trim());
  return path.join(os.homedir(), '.codex');
}

export function installCodex(options: InstallOptions): InstallResult {
  const codexDir = getCodexBaseDir(options.targetDir);
  const hooksPath = path.join(codexDir, 'hooks.json');
  const cliPosix = quotePosixPath(path.resolve(options.cliEntryPath));
  const installedPaths: string[] = [];

  fs.mkdirSync(codexDir, { recursive: true });

  let hooksFile: Record<string, unknown> = {};
  if (fs.existsSync(hooksPath)) {
    try {
      hooksFile = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as Record<string, unknown>;
    } catch {
      hooksFile = {};
    }
  }

  const hooks = (
    hooksFile.hooks && typeof hooksFile.hooks === 'object' ? hooksFile.hooks : {}
  ) as Record<string, unknown[]>;

  const desired: Record<string, { hooks: Array<{ type: string; command: string; timeout: number }> }> = {
    UserPromptSubmit: {
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook codex user-prompt-submit #project-memory`,
          timeout: 10,
        },
      ],
    },
    PostToolUse: {
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook codex post-tool-use #project-memory`,
          timeout: 5,
        },
      ],
    },
    Stop: {
      hooks: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook codex stop #project-memory`,
          timeout: 15,
        },
      ],
    },
  };

  for (const [eventKey, group] of Object.entries(desired)) {
    const existingList = Array.isArray(hooks[eventKey]) ? hooks[eventKey]! : [];
    const preserved = existingList.filter((item) => !isOurCodexHookGroup(item));
    preserved.push(group);
    hooks[eventKey] = preserved;
  }

  hooksFile.hooks = hooks;
  fs.writeFileSync(hooksPath, JSON.stringify(hooksFile, null, 2), 'utf8');
  installedPaths.push(hooksPath);

  if (options.skillsSourceDir && fs.existsSync(options.skillsSourceDir)) {
    const skillsDir = path.join(codexDir, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
    for (const entry of fs.readdirSync(options.skillsSourceDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dest = path.join(skillsDir, entry.name);
      copyDirectoryRecursive(path.join(options.skillsSourceDir, entry.name), dest);
      installedPaths.push(dest);
    }
  }

  return {
    host: 'codex',
    installedPaths,
    notes: [
      `Merged Project_Memory hooks losslessly into ${hooksPath}`,
      `Optional MCP registration: codex mcp add project-memory -- node "${cliPosix}" mcp`,
    ],
  };
}

export function uninstallCodex(customDir?: string): { removed: boolean; hooksPath: string } {
  const codexDir = getCodexBaseDir(customDir);
  const hooksPath = path.join(codexDir, 'hooks.json');
  let changed = false;

  if (fs.existsSync(hooksPath)) {
    try {
      const hooksFile = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as Record<string, unknown>;
      if (hooksFile.hooks && typeof hooksFile.hooks === 'object') {
        const hooks = hooksFile.hooks as Record<string, unknown[]>;
        for (const key of Object.keys(hooks)) {
          const list = hooks[key];
          if (!Array.isArray(list)) continue;
          const next = list.filter((item) => !isOurCodexHookGroup(item));
          if (next.length !== list.length) {
            changed = true;
            if (next.length === 0) {
              delete hooks[key];
            } else {
              hooks[key] = next;
            }
          }
        }
        fs.writeFileSync(hooksPath, JSON.stringify(hooksFile, null, 2), 'utf8');
      }
    } catch {
      // ignore malformed hooks file
    }
  }

  for (const skillName of ['memory-distill', 'memory-cross-project']) {
    const skillPath = path.join(codexDir, 'skills', skillName);
    if (fs.existsSync(skillPath)) {
      fs.rmSync(skillPath, { recursive: true, force: true });
      changed = true;
    }
  }

  return { removed: changed, hooksPath };
}
