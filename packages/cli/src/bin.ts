#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMcpClientRulesAnchor,
  buildWebClientBundle,
  getHostAdapter,
  installAntigravity,
  installClaudeCode,
  installCodex,
  uninstallAntigravity,
  uninstallClaudeCode,
  uninstallCodex,
} from '@project-memory/adapters';
import {
  applyGitTrackMode,
  getGlobalConfigPath,
  getProjectConfigPath,
  loadRegistry,
  MemoryEngine,
  parseMemoryPatchFromText,
  saveConfigLayer,
  type ClientProtocolKind,
  type DistillMode,
  type GitTrackMode,
  type MemorySectionKey,
} from '@project-memory/core';
import { startMcpStdioServer } from '@project-memory/mcp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');

function readStdinSync(): string {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function copyToClipboard(text: string): boolean {
  try {
    if (process.platform === 'win32') {
      execFileSync('clip', [], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
      return true;
    }
    if (process.platform === 'darwin') {
      execFileSync('pbcopy', [], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
      return true;
    }
    execFileSync('xclip', ['-selection', 'clipboard'], {
      input: text,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function printHelp(): void {
  console.log(`Project_Memory (mem) v0.1.0 — Cross-conversation, token-efficient AI project memory

Usage:
  mem init [--cwd <dir>]                         Initialize or refresh MEMORY.md (0-token)
  mem status [--cwd <dir>]                       Show workspace kind, git mode, token estimate & links
  mem read [--cwd <dir>] [--budget <n>]          Print budgeted memory wrapped in authority envelope
  mem sync [--cwd <dir>] [--summary "..."]       Run 0-token sync (tree, git, registry, optional summary)
  mem commit --json '<patch>' [--cwd <dir>]      Apply incremental MemoryPatch JSON (no full rewrite)
  mem link <path|name> [--one-way]               Link another project in local registry & MEMORY.md
  mem unlink <path|name> [--one-way]             Remove a cross-project link
  mem fetch-link <project> [--sections focus,decisions]
                                                 Slice specific sections from a linked project
  mem export [--client chatgpt|claude-web|gemini-web|generic] [--lang zh|en] [--budget <n>] [--clipboard] [--no-guard]
                                                 Export conflict-safe startup bundle for web AI clients
  mem ingest [--file <path>] [--cwd <dir>]       Ingest MEMORY_PATCH block (from file or stdin) into MEMORY.md
  mem guard [--client chatgpt|mcp] [--lang zh|en]
                                                 Print Custom Instructions / MCP rules anchor
  mem git-mode <local-exclude|tracked> [--global]
                                                 Switch MEMORY.md git tracking mode
  mem config --distill <deterministic|hybrid|llm> [--budget <n>] [--project]
                                                 Update global or per-project configuration
  mem install <antigravity|claude-code|codex|all> [--no-mcp] [--no-t3] [--target <dir>]
  mem uninstall <antigravity|claude-code|codex|all> [--no-t3] [--target <dir>]
  mem hook <antigravity|claude-code|codex> <event>     Internal lifecycle hook entrypoint
  mem mcp                                        Start zero-dependency Stdio MCP server
`);
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const command = argv[0];
  const rest = argv.slice(1);
  const cwd = getFlagValue(rest, '--cwd') ?? process.cwd();
  const engine = new MemoryEngine({ cliEntryPath: __filename });

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  if (command === 'mcp') {
    startMcpStdioServer(__filename);
    return;
  }

  if (command === 'hook') {
    const hostName = rest[0] ?? '';
    const eventArg = rest[1] ?? '';
    const adapter = getHostAdapter(hostName);
    if (!adapter) {
      process.stdout.write('{}\n');
      return;
    }
    const stdinRaw = readStdinSync();
    const event = adapter.normalizeEvent(eventArg, stdinRaw, rest.slice(2));
    const outcome = engine.handleEvent(event);
    const formatted = adapter.formatOutput(event, outcome);
    if (formatted.stderr) process.stderr.write(`${formatted.stderr}\n`);
    process.stdout.write(`${formatted.stdout}\n`);
    process.exitCode = formatted.exitCode;
    return;
  }

  if (command === 'distill-bg') {
    const transcript = getFlagValue(rest, '--transcript');
    await engine.runBackgroundDistill(cwd, transcript);
    return;
  }

  if (command === 'init' || command === 'sync') {
    const summary = getFlagValue(rest, '--summary');
    const res = engine.syncProject(
      cwd,
      summary ? { sessionSummary: summary } : undefined,
      { forceWrite: command === 'init' },
    );
    console.log(
      JSON.stringify(
        {
          ok: true,
          projectName: res.workspace.projectName,
          workspaceKind: res.workspace.kind,
          memoryPath: res.workspace.memoryPath,
          updated: res.updated,
          estimatedTokens: res.estimatedTokens,
          linkedProjects: res.doc.linkedProjects.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'status') {
    const { workspace, config } = engine.resolve(cwd);
    const synced = engine.syncProject(cwd);
    const registry = loadRegistry();
    console.log(
      JSON.stringify(
        {
          workspace,
          memoryExists: fs.existsSync(workspace.memoryPath),
          estimatedTokens: synced.estimatedTokens,
          budgetTokens: config.budgets.totalTokens,
          gitTrackMode: config.gitTrackMode,
          distillMode: config.distillMode,
          globalConfigPath: getGlobalConfigPath(),
          projectConfigPath: getProjectConfigPath(workspace.rootPath),
          decisionsCount: synced.doc.decisions.length,
          nextStepsCount: synced.doc.nextSteps.length,
          rollingSessionsCount: synced.doc.rollingSessions.length,
          linkedProjects: synced.doc.linkedProjects.map((l) => ({
            name: l.name,
            relation: l.relation,
            memoryPath: l.memoryPath,
          })),
          totalRegisteredProjects: Object.keys(registry.projects).length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'read') {
    const budgetRaw = getFlagValue(rest, '--budget');
    const prompt = getFlagValue(rest, '--prompt');
    const budgetTokens = budgetRaw ? Number(budgetRaw) : undefined;
    const res = engine.readBudgetedMemory(cwd, {
      budgetTokens: budgetTokens && Number.isFinite(budgetTokens) ? budgetTokens : undefined,
      promptForLinkRouting: prompt,
      force: true,
    });
    console.log(res.envelope);
    return;
  }

  if (command === 'commit') {
    const jsonArg = getFlagValue(rest, '--json') ?? readStdinSync();
    const patch = parseMemoryPatchFromText(jsonArg);
    if (!patch) {
      console.error('Invalid or empty MemoryPatch JSON. Pass --json \'{"sessionSummary":"..."}\' or pipe via stdin.');
      process.exitCode = 1;
      return;
    }
    const res = engine.commitPatch(cwd, patch);
    console.log(
      JSON.stringify(
        {
          ok: true,
          memoryPath: res.workspace.memoryPath,
          estimatedTokens: res.estimatedTokens,
          archivedSessionsCount: res.archivedSessionsCount,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'link') {
    const target = rest.find((a) => !a.startsWith('--'));
    if (!target) {
      console.error('Usage: mem link <target-project-path-or-name> [--one-way]');
      process.exitCode = 1;
      return;
    }
    const res = engine.linkProject(cwd, target, !hasFlag(rest, '--one-way'));
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return;
  }

  if (command === 'unlink') {
    const target = rest.find((a) => !a.startsWith('--'));
    if (!target) {
      console.error('Usage: mem unlink <target-project-path-or-name> [--one-way]');
      process.exitCode = 1;
      return;
    }
    const res = engine.unlinkProject(cwd, target, !hasFlag(rest, '--one-way'));
    console.log(JSON.stringify({ ok: res.removed, ...res }, null, 2));
    return;
  }

  if (command === 'fetch-link') {
    const target = rest.find((a) => !a.startsWith('--'));
    if (!target) {
      console.error('Usage: mem fetch-link <project-name-or-path> [--sections focus,decisions]');
      process.exitCode = 1;
      return;
    }
    const sectionsRaw = getFlagValue(rest, '--sections') ?? 'focus,decisions';
    const sections = sectionsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean) as MemorySectionKey[];
    const slice = engine.fetchLinkedSection(cwd, target, sections);
    if (!slice) {
      console.error(`Linked project not found: ${target}`);
      process.exitCode = 1;
      return;
    }
    console.log(slice.content);
    return;
  }

  if (command === 'export') {
    const client = (getFlagValue(rest, '--client') ?? 'chatgpt') as ClientProtocolKind;
    const lang = (getFlagValue(rest, '--lang') ?? 'zh') as 'zh' | 'en';
    const budgetRaw = getFlagValue(rest, '--budget');
    const budgetTokens = budgetRaw ? Number(budgetRaw) : undefined;
    const bundle = buildWebClientBundle({
      cwd,
      client,
      lang,
      budgetTokens: budgetTokens && Number.isFinite(budgetTokens) ? budgetTokens : undefined,
      includeGuard: !hasFlag(rest, '--no-guard'),
    });
    if (hasFlag(rest, '--clipboard')) {
      const copied = copyToClipboard(bundle.fullBundle);
      console.error(
        copied
          ? `Copied ${bundle.client} bundle (~${bundle.estimatedTokens} tokens) to clipboard.`
          : 'Clipboard copy unavailable on this platform; printed to stdout.',
      );
    }
    console.log(bundle.fullBundle);
    return;
  }

  if (command === 'guard') {
    const client = getFlagValue(rest, '--client') ?? 'chatgpt';
    const lang = (getFlagValue(rest, '--lang') ?? 'zh') as 'zh' | 'en';
    if (client === 'mcp') {
      console.log(buildMcpClientRulesAnchor(lang));
      return;
    }
    const bundle = buildWebClientBundle({
      cwd,
      client: client as ClientProtocolKind,
      lang,
    });
    console.log(bundle.guardPrompt);
    return;
  }

  if (command === 'ingest') {
    const filePath = getFlagValue(rest, '--file');
    const raw = filePath ? fs.readFileSync(path.resolve(filePath), 'utf8') : readStdinSync();
    const res = engine.ingestFromText(cwd, raw);
    console.log(
      JSON.stringify(
        {
          ok: res.applied,
          memoryPath: res.workspace.memoryPath,
          archivedSessionsCount: res.archivedSessionsCount,
          patch: res.patch,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'git-mode') {
    const mode = rest[0] as GitTrackMode | undefined;
    if (mode !== 'local-exclude' && mode !== 'tracked') {
      console.error('Usage: mem git-mode <local-exclude|tracked> [--global]');
      process.exitCode = 1;
      return;
    }
    const { workspace, config } = engine.resolve(cwd);
    const configPath = saveConfigLayer(
      { gitTrackMode: mode },
      { rootPath: workspace.rootPath, projectScope: !hasFlag(rest, '--global') },
    );
    const applied = applyGitTrackMode(workspace, mode, config.memoryFileName);
    console.log(JSON.stringify({ ok: true, gitTrackMode: mode, configPath, ...applied }, null, 2));
    return;
  }

  if (command === 'config') {
    const distill = getFlagValue(rest, '--distill') as DistillMode | undefined;
    const budgetRaw = getFlagValue(rest, '--budget');
    const projectScope = hasFlag(rest, '--project');
    const { workspace } = engine.resolve(cwd);

    const patch: Record<string, unknown> = {};
    if (distill) {
      if (distill !== 'deterministic' && distill !== 'hybrid' && distill !== 'llm') {
        console.error('Invalid --distill mode. Expected deterministic | hybrid | llm.');
        process.exitCode = 1;
        return;
      }
      patch.distillMode = distill;
    }
    if (budgetRaw && Number.isFinite(Number(budgetRaw))) {
      patch.budgets = { totalTokens: Math.max(200, Math.floor(Number(budgetRaw))) };
    }
    const savedPath = saveConfigLayer(patch, { rootPath: workspace.rootPath, projectScope });
    console.log(JSON.stringify({ ok: true, configPath: savedPath, updated: patch }, null, 2));
    return;
  }

  if (command === 'install') {
    const target = (rest[0] ?? 'all').toLowerCase();
    const includeMcp = !hasFlag(rest, '--no-mcp');
    const linkT3Providers = !hasFlag(rest, '--no-t3');
    const customTarget = getFlagValue(rest, '--target');
    const results = [];

    if (target === 'antigravity' || target === 'all') {
      results.push(
        installAntigravity({
          cliEntryPath: __filename,
          skillsSourceDir: SKILLS_DIR,
          includeMcp,
          linkT3Providers,
          targetDir: target === 'antigravity' ? customTarget : undefined,
        }),
      );
    }
    if (target === 'claude-code' || target === 'all') {
      results.push(
        installClaudeCode({
          cliEntryPath: __filename,
          skillsSourceDir: SKILLS_DIR,
          includeMcp,
          targetDir: target === 'claude-code' ? customTarget : undefined,
        }),
      );
    }
    if (target === 'codex' || target === 'all') {
      results.push(
        installCodex({
          cliEntryPath: __filename,
          skillsSourceDir: SKILLS_DIR,
          includeMcp,
          targetDir: target === 'codex' ? customTarget : undefined,
        }),
      );
    }
    if (results.length === 0) {
      console.error(`Unknown install target: ${target}. Expected antigravity | claude-code | codex | all`);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: true, results }, null, 2));
    return;
  }

  if (command === 'uninstall') {
    const target = (rest[0] ?? 'all').toLowerCase();
    const unlinkT3Providers = !hasFlag(rest, '--no-t3');
    const customTarget = getFlagValue(rest, '--target');
    const results = [];
    if (target === 'antigravity' || target === 'all') {
      results.push({
        host: 'antigravity',
        ...uninstallAntigravity(target === 'antigravity' ? customTarget : undefined, {
          unlinkT3Providers,
        }),
      });
    }
    if (target === 'claude-code' || target === 'all') {
      results.push({
        host: 'claude-code',
        ...uninstallClaudeCode(target === 'claude-code' ? customTarget : undefined),
      });
    }
    if (target === 'codex' || target === 'all') {
      results.push({
        host: 'codex',
        ...uninstallCodex(target === 'codex' ? customTarget : undefined),
      });
    }
    console.log(JSON.stringify({ ok: true, results }, null, 2));
    return;
  }

  console.error(`Unknown command: ${command}. Run "mem help" for usage.`);
  process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
