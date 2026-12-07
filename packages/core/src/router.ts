import fs from 'node:fs';
import path from 'node:path';
import type {
  LinkedProjectRef,
  LinkedSlice,
  MemoryConfig,
  MemorySectionKey,
  ResolvedWorkspace,
} from './types.js';
import { extractMemorySections, parseMemoryMarkdown } from './markdown.js';
import { loadRegistry } from './registry.js';
import { normalizeKeyPath, uniqueStrings } from './utils.js';

const SECTION_INTENT_HINTS: Array<{ section: MemorySectionKey; patterns: RegExp[] }> = [
  {
    section: 'map',
    patterns: [/结构|目录|路径|架构|文件|tree|structure|layout|folder|architecture|module/i],
  },
  {
    section: 'decisions',
    patterns: [/决策|规范|约定|契约|坑|冲突|约束|原则|decision|contract|convention|pitfall|rule|spec/i],
  },
  {
    section: 'next',
    patterns: [/计划|待办|下一步|路线|todo|next|milestone|roadmap/i],
  },
  {
    section: 'sessions',
    patterns: [/上次|最近|历史|进度|日志|recent|history|last session|changelog/i],
  },
  {
    section: 'focus',
    patterns: [/状态|目标|进展|当前|focus|status|goal|blocker/i],
  },
];

function inferRequestedSections(prompt: string): MemorySectionKey[] {
  const matched: MemorySectionKey[] = [];
  for (const hint of SECTION_INTENT_HINTS) {
    if (hint.patterns.some((re) => re.test(prompt))) {
      matched.push(hint.section);
    }
  }
  if (matched.length === 0) {
    return ['focus', 'decisions'];
  }
  return matched.slice(0, 2);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(promptLower: string, term: string): boolean {
  const clean = term.trim().toLowerCase();
  if (clean.length < 3) return false;
  // For ASCII alphanumeric terms, avoid accidental substring matches inside unrelated words
  if (/^[a-z0-9_-]+$/.test(clean)) {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(clean)}(?:$|[^a-z0-9])`, 'i');
    return re.test(promptLower);
  }
  return promptLower.includes(clean);
}

/**
 * 0-Token cross-project intent router:
 * Scans the user prompt against linked & registered project names/keywords,
 * then slices ONLY the 1-2 relevant sections from matched external MEMORY.md files.
 */
export function routeLinkedProjectSlices(params: {
  prompt: string;
  currentWorkspace: ResolvedWorkspace;
  linkedProjects: LinkedProjectRef[];
  alreadyInjectedKeys: string[];
  config: MemoryConfig;
}): LinkedSlice[] {
  const { prompt, currentWorkspace, linkedProjects, alreadyInjectedKeys, config } = params;
  if (!config.autoInjectLinkedSlices || !prompt.trim()) {
    return [];
  }

  const promptLower = prompt.toLowerCase();
  const registry = loadRegistry();
  const currentMemKey = normalizeKeyPath(currentWorkspace.memoryPath);

  const registryByMemPath = new Map<string, string>();
  for (const entry of Object.values(registry.projects)) {
    registryByMemPath.set(normalizeKeyPath(entry.memoryPath), entry.projectId);
  }

  const candidates = new Map<
    string,
    { projectId: string; name: string; memoryPath: string; terms: string[]; boost: number }
  >();

  // Priority 1: explicitly linked / sibling projects (keyed by canonical memoryPath to prevent duplicates)
  for (const ref of linkedProjects) {
    const memKey = normalizeKeyPath(ref.memoryPath);
    if (memKey === currentMemKey) continue;
    const canonicalId = ref.projectId || registryByMemPath.get(memKey) || ref.name;
    const terms = uniqueStrings([
      ref.name,
      ref.name.replace(/[_-]+/g, ' '),
      ...ref.keywords,
    ]);
    candidates.set(memKey, {
      projectId: canonicalId,
      name: ref.name,
      memoryPath: ref.memoryPath,
      terms,
      boost: ref.relation === 'manual' ? 3 : 2,
    });
  }

  // Priority 2: any other project in local registry explicitly named in prompt
  for (const entry of Object.values(registry.projects)) {
    if (entry.projectId === currentWorkspace.projectId) continue;
    const memKey = normalizeKeyPath(entry.memoryPath);
    if (memKey === currentMemKey || candidates.has(memKey)) continue;
    candidates.set(memKey, {
      projectId: entry.projectId,
      name: entry.name,
      memoryPath: entry.memoryPath,
      terms: uniqueStrings([entry.name, entry.name.replace(/[_-]+/g, ' ')]),
      boost: 1,
    });
  }

  const scored: Array<{
    candidate: { projectId: string; name: string; memoryPath: string };
    matchedTerms: string[];
    score: number;
  }> = [];

  for (const cand of candidates.values()) {
    if (!fs.existsSync(cand.memoryPath)) continue;
    const hits: string[] = [];
    let score = 0;

    if (matchesTerm(promptLower, cand.name)) {
      hits.push(cand.name);
      score += 5 * cand.boost;
    } else if (promptLower.includes(cand.memoryPath.toLowerCase())) {
      hits.push(path.basename(cand.memoryPath));
      score += 6 * cand.boost;
    }

    for (const term of cand.terms) {
      if (term.toLowerCase() === cand.name.toLowerCase()) continue;
      if (matchesTerm(promptLower, term)) {
        hits.push(term);
        score += 2;
      }
    }

    // Require either explicit project name hit OR >= 2 strong keyword hits to avoid false positives
    const hasNameHit = hits.some((h) => h.toLowerCase() === cand.name.toLowerCase());
    if (hasNameHit || hits.length >= 2) {
      scored.push({ candidate: cand, matchedTerms: uniqueStrings(hits), score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const sections = inferRequestedSections(prompt);
  const alreadySet = new Set(alreadyInjectedKeys);
  const slices: LinkedSlice[] = [];

  for (const item of scored) {
    if (slices.length >= config.maxLinkedSlicesPerTurn) break;
    const sliceKey = `${item.candidate.projectId}:${sections.join(',')}`;
    if (alreadySet.has(sliceKey)) continue;

    try {
      const raw = fs.readFileSync(item.candidate.memoryPath, 'utf8');
      const fakeWorkspace: ResolvedWorkspace = {
        projectId: item.candidate.projectId,
        projectName: item.candidate.name,
        kind: 'directory',
        rootPath: path.dirname(item.candidate.memoryPath),
        memoryPath: item.candidate.memoryPath,
        isGitRepo: false,
        gitBranch: null,
        gitRemoteUrl: null,
      };
      const extDoc = parseMemoryMarkdown(raw, fakeWorkspace);
      const sliced = extractMemorySections(extDoc, sections, config, config.budgets.linkedSliceTokens);
      slices.push({
        projectId: item.candidate.projectId,
        projectName: item.candidate.name,
        memoryPath: item.candidate.memoryPath,
        matchedTerms: item.matchedTerms,
        sections,
        content: sliced.text,
        estimatedTokens: sliced.estimatedTokens,
      });
    } catch {
      // skip unreadable external file safely
    }
  }

  return slices;
}

export function fetchLinkedProjectSection(params: {
  targetMemoryPath: string;
  targetProjectId: string;
  targetProjectName: string;
  sections: MemorySectionKey[];
  config: MemoryConfig;
  maxTokens?: number;
}): LinkedSlice | null {
  const { targetMemoryPath, targetProjectId, targetProjectName, sections, config, maxTokens } = params;
  if (!fs.existsSync(targetMemoryPath)) return null;
  const raw = fs.readFileSync(targetMemoryPath, 'utf8');
  const fakeWorkspace: ResolvedWorkspace = {
    projectId: targetProjectId,
    projectName: targetProjectName,
    kind: 'directory',
    rootPath: path.dirname(targetMemoryPath),
    memoryPath: targetMemoryPath,
    isGitRepo: false,
    gitBranch: null,
    gitRemoteUrl: null,
  };
  const extDoc = parseMemoryMarkdown(raw, fakeWorkspace);
  const chosen: MemorySectionKey[] = sections.length > 0 ? sections : ['focus', 'decisions'];
  const sliced = extractMemorySections(extDoc, chosen, config, maxTokens ?? config.budgets.linkedSliceTokens);
  return {
    projectId: targetProjectId,
    projectName: targetProjectName,
    memoryPath: targetMemoryPath,
    matchedTerms: ['explicit-fetch'],
    sections: chosen,
    content: sliced.text,
    estimatedTokens: sliced.estimatedTokens,
  };
}
