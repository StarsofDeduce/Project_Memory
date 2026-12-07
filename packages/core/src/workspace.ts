import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitTrackMode, MemoryConfig, ResolvedWorkspace } from './types.js';
import { ensureDir, getMemoryHome, hashId, normalizeKeyPath } from './utils.js';

function runGitSafe(cwd: string, args: string[]): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim();
  } catch {
    return null;
  }
}

export function findGitRoot(cwd: string): string | null {
  const out = runGitSafe(cwd, ['rev-parse', '--show-toplevel']);
  return out ? path.resolve(out) : null;
}

export function isGenericUnsafeDir(dirPath: string): boolean {
  const resolved = path.resolve(dirPath);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) return true;

  const home = path.resolve(os.homedir());
  const tmp = path.resolve(os.tmpdir());
  const genericSet = new Set<string>([
    normalizeKeyPath(home),
    normalizeKeyPath(path.join(home, 'Desktop')),
    normalizeKeyPath(path.join(home, 'Downloads')),
    normalizeKeyPath(path.join(home, 'Documents')),
    normalizeKeyPath(tmp),
    normalizeKeyPath('/tmp'),
    normalizeKeyPath('/var/tmp'),
  ]);

  return genericSet.has(normalizeKeyPath(resolved));
}

export function getGeneralInboxRoot(): string {
  const dir = path.join(getMemoryHome(), 'general');
  ensureDir(dir);
  return dir;
}

export function resolveWorkspace(cwdInput: string | undefined, config: MemoryConfig): ResolvedWorkspace {
  const fileName = config.memoryFileName || 'MEMORY.md';

  if (!cwdInput || !cwdInput.trim() || !fs.existsSync(cwdInput)) {
    const rootPath = getGeneralInboxRoot();
    return {
      projectId: 'general-inbox',
      projectName: 'General Workspace',
      kind: 'general-inbox',
      rootPath,
      memoryPath: path.join(rootPath, fileName),
      isGitRepo: false,
      gitBranch: null,
      gitRemoteUrl: null,
    };
  }

  const resolvedCwd = path.resolve(cwdInput);
  const gitRoot = findGitRoot(resolvedCwd);

  if (gitRoot) {
    const branch = runGitSafe(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'detached';
    const remoteUrl = runGitSafe(gitRoot, ['remote', 'get-url', 'origin']);
    const projectName = path.basename(gitRoot) || 'git-project';
    return {
      projectId: hashId(gitRoot),
      projectName,
      kind: 'git-repo',
      rootPath: gitRoot,
      memoryPath: path.join(gitRoot, fileName),
      isGitRepo: true,
      gitBranch: branch,
      gitRemoteUrl: remoteUrl,
    };
  }

  if (isGenericUnsafeDir(resolvedCwd)) {
    const rootPath = getGeneralInboxRoot();
    return {
      projectId: 'general-inbox',
      projectName: 'General Workspace',
      kind: 'general-inbox',
      rootPath,
      memoryPath: path.join(rootPath, fileName),
      isGitRepo: false,
      gitBranch: null,
      gitRemoteUrl: null,
    };
  }

  const projectName = path.basename(resolvedCwd) || 'local-project';
  return {
    projectId: hashId(resolvedCwd),
    projectName,
    kind: 'directory',
    rootPath: resolvedCwd,
    memoryPath: path.join(resolvedCwd, fileName),
    isGitRepo: false,
    gitBranch: null,
    gitRemoteUrl: null,
  };
}

export function applyGitTrackMode(workspace: ResolvedWorkspace, mode: GitTrackMode, memoryFileName: string): {
  updated: boolean;
  excludePath?: string;
} {
  if (!workspace.isGitRepo) {
    return { updated: false };
  }

  const gitDirRaw = runGitSafe(workspace.rootPath, ['rev-parse', '--git-dir']);
  if (!gitDirRaw) {
    return { updated: false };
  }
  const gitDir = path.isAbsolute(gitDirRaw)
    ? gitDirRaw
    : path.resolve(workspace.rootPath, gitDirRaw);
  const excludePath = path.join(gitDir, 'info', 'exclude');
  ensureDir(path.dirname(excludePath));

  const markerStart = '# >>> project-memory (local-exclude)';
  const markerEnd = '# <<< project-memory';
  const entry = memoryFileName.replace(/\\/g, '/');

  const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
  const blockRegex = new RegExp(`${escapeRegex(markerStart)}[\\s\\S]*?${escapeRegex(markerEnd)}\\r?\\n?`, 'g');
  const stripped = current.replace(blockRegex, '').trimEnd();

  if (mode === 'local-exclude') {
    const desiredBlock = `${markerStart}\n${entry}\n.project-memory.local.yaml\n.project-memory.local.json\n${markerEnd}\n`;
    const next = stripped ? `${stripped}\n\n${desiredBlock}` : desiredBlock;
    if (next !== current) {
      fs.writeFileSync(excludePath, next, 'utf8');
      return { updated: true, excludePath };
    }
    return { updated: false, excludePath };
  }

  // tracked mode: remove our local exclude block if present
  const next = stripped ? `${stripped}\n` : '';
  if (next !== current) {
    fs.writeFileSync(excludePath, next, 'utf8');
    return { updated: true, excludePath };
  }
  return { updated: false, excludePath };
}

export function collectGitRecentActivity(rootPath: string): {
  branch: string;
  recentCommits: string[];
  dirtyFiles: string[];
} {
  const branch = runGitSafe(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'none';
  const logRaw = runGitSafe(rootPath, ['log', '-n', '3', '--pretty=format:%h %s']);
  const recentCommits = logRaw ? logRaw.split(/\r?\n/).filter(Boolean) : [];
  const statusRaw = runGitSafe(rootPath, ['status', '--porcelain']);
  const dirtyFiles = statusRaw
    ? statusRaw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.slice(3).trim())
        .filter(Boolean)
    : [];
  return { branch, recentCommits, dirtyFiles };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
