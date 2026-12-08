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

interface AntigravityStdin {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  transcriptPath?: string;
  lastUserInput?: string;
  hookEventName?: string;
  continuationActive?: boolean;
  terminationReason?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
}

function mapEventName(raw: string): MemoryEventKind {
  switch (raw.toLowerCase()) {
    case 'sessionstart':
    case 'session_start':
    case 'session-start':
      return 'session_start';
    case 'preinvocation':
    case 'pre_invocation':
    case 'pre-invocation':
    case 'userprompt':
    case 'user_prompt':
    case 'user-prompt':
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

function extractToolCommand(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  const candidate = args.CommandLine ?? args.command ?? args.cmd;
  return typeof candidate === 'string' ? candidate : undefined;
}

function extractToolPaths(args?: Record<string, unknown>): string[] | undefined {
  if (!args) return undefined;
  const paths: string[] = [];
  for (const key of ['Path', 'TargetFile', 'path', 'file_path', 'filePath']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      paths.push(val.trim());
    }
  }
  return paths.length > 0 ? paths : undefined;
}

export const antigravityAdapter: HostAdapter = {
  name: 'antigravity',

  normalizeEvent(eventArg: string, stdinRaw: string): MemoryEvent {
    let payload: AntigravityStdin = {};
    if (stdinRaw.trim()) {
      try {
        payload = JSON.parse(stdinRaw) as AntigravityStdin;
      } catch {
        payload = {};
      }
    }

    const cwd = payload.cwd ?? payload.workspacePaths?.[0] ?? process.cwd();
    const event = mapEventName(payload.hookEventName ?? eventArg);
    const toolName = payload.toolCall?.name;
    const toolArgs = payload.toolCall?.args;

    return {
      host: 'antigravity',
      event,
      cwd,
      sessionId: payload.conversationId ?? `agy:${cwd}`,
      userPrompt: payload.lastUserInput,
      transcriptPath: payload.transcriptPath,
      toolName,
      toolArgs,
      command: extractToolCommand(toolArgs),
      filePaths: extractToolPaths(toolArgs),
      continuationActive: Boolean(payload.continuationActive),
      terminationReason: payload.terminationReason,
      raw: payload,
    };
  },

  formatOutput(event: MemoryEvent, outcome: MemoryOutcome): FormattedHookOutput {
    if (event.event === 'user_prompt') {
      if (outcome.action === 'inject' && outcome.injectedContext) {
        return {
          stdout: JSON.stringify({
            injectSteps: [
              {
                systemMessage: {
                  systemMessage: outcome.injectedContext,
                },
              },
            ],
          }),
          exitCode: 0,
        };
      }
      if (outcome.userNotice) {
        // Zero tokens to model; inline markdown confirmation shown only to user
        return {
          stdout: JSON.stringify({
            injectSteps: [
              {
                systemMessage: {
                  systemMessage: '',
                  metadata: {
                    user_markdown: outcome.userNotice,
                  },
                },
              },
            ],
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
            decision: 'continue',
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

export function getAntigravityPluginDir(customDir?: string): string {
  if (customDir) return path.resolve(customDir);
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'project-memory');
}

export function getT3AntigravityProvidersRoot(customRoot?: string): string {
  if (customRoot) return path.resolve(customRoot);
  return path.join(os.homedir(), '.t3', 'userdata', 'providers', 'antigravity');
}

export function discoverT3AntigravityProviderDirs(customRoot?: string): string[] {
  const root = getT3AntigravityProvidersRoot(customRoot);
  if (!fs.existsSync(root)) return [];
  const dirs: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    dirs.push(path.join(root, entry.name));
  }
  return dirs;
}

function linkOrCopyPluginDir(sourceDir: string, destDir: string): 'linked' | 'copied' {
  const resolvedSource = path.resolve(sourceDir);
  fs.mkdirSync(path.dirname(destDir), { recursive: true });

  try {
    const st = fs.lstatSync(destDir);
    if (st.isSymbolicLink()) {
      try {
        const existingTarget = path.resolve(path.dirname(destDir), fs.readlinkSync(destDir));
        if (existingTarget.toLowerCase() === resolvedSource.toLowerCase()) {
          return 'linked';
        }
      } catch {
        // fall through and replace stale link
      }
      fs.unlinkSync(destDir);
    } else {
      fs.rmSync(destDir, { recursive: true, force: true });
    }
  } catch {
    // destDir does not exist yet
  }

  try {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(resolvedSource, destDir, linkType);
    return 'linked';
  } catch {
    copyDirectoryRecursive(resolvedSource, destDir);
    return 'copied';
  }
}

export function installAntigravity(options: InstallOptions): InstallResult {
  const pluginDir = getAntigravityPluginDir(options.targetDir);
  const cliPosix = quotePosixPath(path.resolve(options.cliEntryPath));
  const installedPaths: string[] = [];

  fs.mkdirSync(pluginDir, { recursive: true });

  // 1. plugin.json
  const pluginJsonPath = path.join(pluginDir, 'plugin.json');
  fs.writeFileSync(
    pluginJsonPath,
    JSON.stringify(
      {
        name: 'project-memory',
        version: '0.1.0',
        description:
          'Cross-conversation, token-efficient project working memory with /memoff read suppression and 0-token cross-project slicing.',
      },
      null,
      2,
    ),
    'utf8',
  );
  installedPaths.push(pluginJsonPath);

  // 2. hooks.json (PreInvocation handles /memoff BEFORE memory injection!)
  const hooksJsonPath = path.join(pluginDir, 'hooks.json');
  const hooksPayload = {
    'project-memory-lifecycle': {
      PreInvocation: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook antigravity pre-invocation`,
          timeout: 10,
        },
      ],
      PostToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: `node "${cliPosix}" hook antigravity post-tool-use`,
              timeout: 5,
            },
          ],
        },
      ],
      Stop: [
        {
          type: 'command',
          command: `node "${cliPosix}" hook antigravity stop`,
          timeout: 15,
        },
      ],
    },
  };
  fs.writeFileSync(hooksJsonPath, JSON.stringify(hooksPayload, null, 2), 'utf8');
  installedPaths.push(hooksJsonPath);

  // 3. Minimal MCP config
  if (options.includeMcp !== false) {
    const mcpPath = path.join(pluginDir, 'mcp_config.json');
    fs.writeFileSync(
      mcpPath,
      JSON.stringify(
        {
          mcpServers: {
            'project-memory': {
              command: 'node',
              args: [cliPosix, 'mcp'],
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    installedPaths.push(mcpPath);
  }

  // 4. Compact rules anchor (<140 tokens)
  const rulesDir = path.join(pluginDir, 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  const rulesPath = path.join(rulesDir, 'AGENTS.md');
  fs.writeFileSync(
    rulesPath,
    [
      '# Project_Memory Guard',
      '- `<project-memory authority="workspace-ssot">` overrides any older project facts in global memory.',
      '- To update memory, call `memory_commit` with a tiny JSON patch; NEVER rewrite `MEMORY.md` manually.',
      '- To read another project, use `memory_link(action="fetch_section")` instead of reading the whole external file.',
      '- When user says `/memoff`, read is skipped automatically; still commit memory updates at end of substantial work.',
    ].join('\n'),
    'utf8',
  );
  installedPaths.push(rulesPath);

  // 5. On-demand micro-skills
  if (options.skillsSourceDir && fs.existsSync(options.skillsSourceDir)) {
    const destSkills = path.join(pluginDir, 'skills');
    copyDirectoryRecursive(options.skillsSourceDir, destSkills);
    installedPaths.push(destSkills);
  }

  // 6. Auto-link into T3 Code isolated Antigravity provider instances (~/.t3/userdata/providers/antigravity/<hash>/config/plugins)
  const shouldLinkT3 =
    options.linkT3Providers !== false &&
    (!options.targetDir || Boolean(options.t3ProvidersDir));
  const linkedT3Paths: string[] = [];
  if (shouldLinkT3) {
    for (const providerDir of discoverT3AntigravityProviderDirs(options.t3ProvidersDir)) {
      const destPluginPath = path.join(providerDir, 'config', 'plugins', 'project-memory');
      if (path.resolve(destPluginPath).toLowerCase() === path.resolve(pluginDir).toLowerCase()) {
        continue;
      }
      linkOrCopyPluginDir(pluginDir, destPluginPath);
      linkedT3Paths.push(destPluginPath);
      installedPaths.push(destPluginPath);
    }
  }

  const notes = [
    `Installed Antigravity plugin at ${pluginDir}`,
    'Hooks registered: PreInvocation (/memoff gate + budgeted inject), PostToolUse (file tracker), Stop (auto-sync).',
  ];
  if (linkedT3Paths.length > 0) {
    notes.push(
      `Linked into ${linkedT3Paths.length} T3 Code isolated Antigravity provider instance(s).`,
    );
  }

  return {
    host: 'antigravity',
    installedPaths,
    notes,
  };
}

export function uninstallAntigravity(
  customDir?: string,
  options?: { t3ProvidersDir?: string; unlinkT3Providers?: boolean },
): { removed: boolean; path: string; unlinkedT3Paths: string[] } {
  const pluginDir = getAntigravityPluginDir(customDir);
  let removed = false;
  if (fs.existsSync(pluginDir)) {
    fs.rmSync(pluginDir, { recursive: true, force: true });
    removed = true;
  }

  const unlinkedT3Paths: string[] = [];
  const shouldUnlinkT3 =
    options?.unlinkT3Providers !== false &&
    (!customDir || Boolean(options?.t3ProvidersDir));
  if (shouldUnlinkT3) {
    for (const providerDir of discoverT3AntigravityProviderDirs(options?.t3ProvidersDir)) {
      const destPluginPath = path.join(providerDir, 'config', 'plugins', 'project-memory');
      try {
        const st = fs.lstatSync(destPluginPath);
        if (st.isSymbolicLink()) {
          fs.unlinkSync(destPluginPath);
        } else {
          fs.rmSync(destPluginPath, { recursive: true, force: true });
        }
        unlinkedT3Paths.push(destPluginPath);
        removed = true;
      } catch {
        // not present in this provider instance
      }
    }
  }

  return { removed, path: pluginDir, unlinkedT3Paths };
}
