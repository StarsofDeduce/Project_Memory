import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { DistillMode, GitTrackMode, MemoryConfig, PartialMemoryConfig } from './types.js';
import { atomicWriteFile, getMemoryHome, hashId } from './utils.js';

export const DEFAULT_CONFIG: MemoryConfig = {
  version: 1,
  memoryFileName: 'MEMORY.md',
  gitTrackMode: 'local-exclude',
  distillMode: 'hybrid',
  maxDecisions: 12,
  maxNextSteps: 6,
  maxRollingSessions: 5,
  treeMaxDepth: 3,
  treeMaxEntriesPerDir: 8,
  treeIgnorePatterns: [
    '.git',
    'node_modules',
    'dist',
    'build',
    'out',
    '.next',
    '.nuxt',
    '.turbo',
    '.cache',
    'coverage',
    '__pycache__',
    '.venv',
    'venv',
    'target',
    '.idea',
    '.vscode',
    '.DS_Store',
  ],
  autoDiscoverSiblingLinks: true,
  autoInjectLinkedSlices: true,
  maxLinkedSlicesPerTurn: 2,
  hybridMinEditedFiles: 1,
  hybridMinPromptChars: 120,
  maxHookDepth: 3,
  conflictGuardEnabled: true,
  budgets: {
    totalTokens: 1200,
    focusTokens: 180,
    mapTokens: 280,
    decisionsTokens: 300,
    nextTokens: 140,
    sessionsTokens: 180,
    linksTokens: 120,
    linkedSliceTokens: 350,
  },
  llm: {
    enabled: false,
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    apiKeyEnv: 'PROJECT_MEMORY_LLM_API_KEY',
    timeoutMs: 12000,
    maxInputChars: 12000,
  },
};

export function getGlobalConfigPath(): string {
  return path.join(getMemoryHome(), 'config.yaml');
}

export function getProjectConfigPath(rootPath: string): string {
  return path.join(getMemoryHome(), 'projects', `${hashId(rootPath)}.yaml`);
}

function readYamlLayer(filePath: string): PartialMemoryConfig | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    if (filePath.endsWith('.json')) {
      return JSON.parse(raw) as PartialMemoryConfig;
    }
    const parsed = YAML.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as PartialMemoryConfig) : null;
  } catch {
    return null;
  }
}

export function mergeConfig(base: MemoryConfig, ...layers: Array<PartialMemoryConfig | null | undefined>): MemoryConfig {
  let result: MemoryConfig = {
    ...base,
    treeIgnorePatterns: [...base.treeIgnorePatterns],
    budgets: { ...base.budgets },
    llm: { ...base.llm },
  };

  for (const layer of layers) {
    if (!layer) continue;
    result = {
      ...result,
      ...layer,
      treeIgnorePatterns: layer.treeIgnorePatterns
        ? [...layer.treeIgnorePatterns]
        : result.treeIgnorePatterns,
      budgets: {
        ...result.budgets,
        ...(layer.budgets ?? {}),
      },
      llm: {
        ...result.llm,
        ...(layer.llm ?? {}),
      },
    };
  }

  return result;
}

function readEnvLayer(): PartialMemoryConfig {
  const layer: PartialMemoryConfig = {};
  const mode = process.env.PROJECT_MEMORY_DISTILL_MODE?.trim() as DistillMode | undefined;
  if (mode === 'deterministic' || mode === 'hybrid' || mode === 'llm') {
    layer.distillMode = mode;
  }
  const gitMode = process.env.PROJECT_MEMORY_GIT_MODE?.trim() as GitTrackMode | undefined;
  if (gitMode === 'local-exclude' || gitMode === 'tracked') {
    layer.gitTrackMode = gitMode;
  }
  const budget = Number(process.env.PROJECT_MEMORY_BUDGET_TOKENS);
  if (Number.isFinite(budget) && budget >= 200) {
    layer.budgets = { totalTokens: Math.floor(budget) };
  }
  return layer;
}

export function loadConfig(rootPath?: string): MemoryConfig {
  const globalLayer = readYamlLayer(getGlobalConfigPath());
  const projectOverride = rootPath ? readYamlLayer(getProjectConfigPath(rootPath)) : null;
  const repoLocalYaml = rootPath ? readYamlLayer(path.join(rootPath, '.project-memory.local.yaml')) : null;
  const repoLocalJson = rootPath ? readYamlLayer(path.join(rootPath, '.project-memory.local.json')) : null;
  const envLayer = readEnvLayer();

  return mergeConfig(
    DEFAULT_CONFIG,
    globalLayer,
    projectOverride,
    repoLocalYaml,
    repoLocalJson,
    envLayer,
  );
}

export function saveConfigLayer(
  patch: PartialMemoryConfig,
  options?: { rootPath?: string; projectScope?: boolean },
): string {
  const targetPath =
    options?.projectScope && options.rootPath
      ? getProjectConfigPath(options.rootPath)
      : getGlobalConfigPath();

  const existing = readYamlLayer(targetPath) ?? {};
  const merged: PartialMemoryConfig = {
    ...existing,
    ...patch,
    budgets:
      existing.budgets || patch.budgets
        ? { ...(existing.budgets ?? {}), ...(patch.budgets ?? {}) }
        : undefined,
    llm:
      existing.llm || patch.llm
        ? { ...(existing.llm ?? {}), ...(patch.llm ?? {}) }
        : undefined,
  };

  const cleaned = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  atomicWriteFile(targetPath, YAML.stringify(cleaned));
  return targetPath;
}
