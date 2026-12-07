import fs from 'node:fs';
import path from 'node:path';
import type { MemoryConfig } from './types.js';
import { hashId, uniqueStrings } from './utils.js';

export interface ProjectMapSnapshot {
  tree: string;
  fingerprint: string;
  stackSummary: string;
  detectedKeywords: string[];
  dependencyRefs: string[];
}

const KEY_ENTRY_FILES = new Set([
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'Dockerfile',
  'docker-compose.yml',
  'Makefile',
  'README.md',
  'index.ts',
  'index.js',
  'main.ts',
  'main.py',
  'main.go',
  'main.rs',
  'app.ts',
  'app.tsx',
  'server.ts',
  'bin.ts',
]);

function shouldIgnore(name: string, ignoreSet: Set<string>, memoryFileName: string): boolean {
  if (name === memoryFileName) return true;
  if (ignoreSet.has(name)) return true;
  if (name.endsWith('.tsbuildinfo') || name.endsWith('.tmp')) return true;
  return false;
}

export function buildCompactProjectMap(rootPath: string, config: MemoryConfig): ProjectMapSnapshot {
  const ignoreSet = new Set(config.treeIgnorePatterns);
  const lines: string[] = [];
  const fingerprintParts: string[] = [];
  const keywords: string[] = [];
  const stackHints: string[] = [];
  const dependencyRefs: string[] = [];

  if (!fs.existsSync(rootPath)) {
    return {
      tree: '(empty workspace)',
      fingerprint: hashId('empty'),
      stackSummary: 'general',
      detectedKeywords: [],
      dependencyRefs: [],
    };
  }

  // Detect stack & local workspace/file dependency references (0-token)
  const pkgPath = path.join(rootPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        workspaces?: string[];
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) keywords.push(pkg.name.replace(/^@[^/]+\//, ''));
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if ('typescript' in allDeps || fs.existsSync(path.join(rootPath, 'tsconfig.json'))) {
        stackHints.push('TypeScript');
      } else {
        stackHints.push('Node.js');
      }
      if ('react' in allDeps || 'next' in allDeps) stackHints.push('React/Next');
      if ('vue' in allDeps) stackHints.push('Vue');
      if (pkg.workspaces && pkg.workspaces.length > 0) stackHints.push('Monorepo');

      for (const [depName, depVer] of Object.entries(allDeps)) {
        if (typeof depVer === 'string' && (depVer.startsWith('file:') || depVer.startsWith('link:'))) {
          const target = depVer.replace(/^(?:file|link):/, '');
          dependencyRefs.push(path.resolve(rootPath, target));
        } else if (depName.startsWith('@')) {
          keywords.push(depName);
        }
      }
    } catch {
      stackHints.push('Node.js');
    }
  }
  if (fs.existsSync(path.join(rootPath, 'pyproject.toml')) || fs.existsSync(path.join(rootPath, 'requirements.txt'))) {
    stackHints.push('Python');
  }
  if (fs.existsSync(path.join(rootPath, 'go.mod'))) stackHints.push('Go');
  if (fs.existsSync(path.join(rootPath, 'Cargo.toml'))) stackHints.push('Rust');
  if (fs.existsSync(path.join(rootPath, 'pom.xml')) || fs.existsSync(path.join(rootPath, 'build.gradle'))) {
    stackHints.push('Java');
  }

  const walk = (dir: string, depth: number, prefix: string): void => {
    if (depth > config.treeMaxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const filtered = entries
      .filter((e) => !shouldIgnore(e.name, ignoreSet, config.memoryFileName))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        const aKey = KEY_ENTRY_FILES.has(a.name) ? 0 : 1;
        const bKey = KEY_ENTRY_FILES.has(b.name) ? 0 : 1;
        if (aKey !== bKey) return aKey - bKey;
        return a.name.localeCompare(b.name);
      });

    const limit = config.treeMaxEntriesPerDir;
    const shown = filtered.slice(0, limit);
    const hiddenCount = Math.max(0, filtered.length - shown.length);

    for (let i = 0; i < shown.length; i += 1) {
      const entry = shown[i]!;
      const isLast = i === shown.length - 1 && hiddenCount === 0;
      const connector = isLast ? '└─ ' : '├─ ';
      const rel = path.relative(rootPath, path.join(dir, entry.name)).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        lines.push(`${prefix}${connector}${entry.name}/`);
        fingerprintParts.push(`D:${rel}`);
        if (depth <= 2) keywords.push(entry.name);
        walk(path.join(dir, entry.name), depth + 1, prefix + (isLast ? '   ' : '│  '));
      } else {
        lines.push(`${prefix}${connector}${entry.name}`);
        fingerprintParts.push(`F:${rel}`);
      }
    }

    if (hiddenCount > 0) {
      lines.push(`${prefix}└─ (+${hiddenCount} more)`);
      fingerprintParts.push(`H:${path.relative(rootPath, dir)}:${hiddenCount}`);
    }
  };

  lines.push(`${path.basename(rootPath) || '.'}/`);
  walk(rootPath, 1, '');

  const tree = lines.join('\n');
  const stackSummary = stackHints.length > 0 ? uniqueStrings(stackHints).join(', ') : 'General';
  const fingerprint = hashId(`${stackSummary}\n${fingerprintParts.join('|')}`, 16);

  return {
    tree,
    fingerprint,
    stackSummary,
    detectedKeywords: uniqueStrings(keywords).slice(0, 12),
    dependencyRefs: uniqueStrings(dependencyRefs),
  };
}
