import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type {
  DecisionItem,
  LinkedProjectRef,
  MemoryConfig,
  MemoryDocument,
  MemoryPatch,
  MemorySectionKey,
  ResolvedWorkspace,
  SessionLogEntry,
} from './types.js';
import {
  atomicWriteFile,
  ensureDir,
  estimateTokens,
  getMemoryHome,
  isoNow,
  todayDate,
  truncateToTokenBudget,
  uniqueStrings,
} from './utils.js';

const SECTION_MARKERS: Record<MemorySectionKey, { start: string; end: string; heading: string }> = {
  focus: {
    start: '<!-- pm:section:focus:start -->',
    end: '<!-- pm:section:focus:end -->',
    heading: '## 1. Active Focus',
  },
  map: {
    start: '<!-- pm:section:map:start -->',
    end: '<!-- pm:section:map:end -->',
    heading: '## 2. Project Map',
  },
  decisions: {
    start: '<!-- pm:section:decisions:start -->',
    end: '<!-- pm:section:decisions:end -->',
    heading: '## 3. Decisions & Pitfalls',
  },
  next: {
    start: '<!-- pm:section:next:start -->',
    end: '<!-- pm:section:next:end -->',
    heading: '## 4. Next Steps',
  },
  sessions: {
    start: '<!-- pm:section:sessions:start -->',
    end: '<!-- pm:section:sessions:end -->',
    heading: '## 5. Rolling Sessions',
  },
  links: {
    start: '<!-- pm:section:links:start -->',
    end: '<!-- pm:section:links:end -->',
    heading: '## 6. Linked Projects',
  },
};

export function createEmptyDocument(workspace: ResolvedWorkspace): MemoryDocument {
  return {
    projectId: workspace.projectId,
    projectName: workspace.projectName,
    workspaceKind: workspace.kind,
    rootPath: workspace.rootPath,
    updatedAt: isoNow(),
    gitBranch: workspace.gitBranch ?? 'none',
    tags: [],
    oneLiner: `${workspace.projectName} workspace memory`,
    focus: {
      goal: 'Initialize project context and active goals.',
      status: 'active',
      blockers: [],
    },
    projectMap: {
      fingerprint: '',
      tree: '(pending scan)',
      stackSummary: 'General',
    },
    decisions: [],
    nextSteps: [],
    rollingSessions: [],
    linkedProjects: [],
  };
}

function extractMarkedBlock(markdown: string, key: MemorySectionKey): string | null {
  const { start, end } = SECTION_MARKERS[key];
  const sIdx = markdown.indexOf(start);
  if (sIdx === -1) return null;
  const eIdx = markdown.indexOf(end, sIdx + start.length);
  if (eIdx === -1) return null;
  return markdown.slice(sIdx + start.length, eIdx).trim();
}

export function parseMemoryMarkdown(raw: string, workspace: ResolvedWorkspace): MemoryDocument {
  const doc = createEmptyDocument(workspace);
  if (!raw.trim()) return doc;

  // Parse YAML frontmatter
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch && fmMatch[1]) {
    try {
      const fm = YAML.parse(fmMatch[1]) as Record<string, unknown>;
      if (typeof fm.project_id === 'string' && fm.project_id) doc.projectId = fm.project_id;
      if (typeof fm.project_name === 'string' && fm.project_name) doc.projectName = fm.project_name;
      if (typeof fm.updated_at === 'string' && fm.updated_at) doc.updatedAt = fm.updated_at;
      if (typeof fm.git_branch === 'string' && fm.git_branch) doc.gitBranch = fm.git_branch;
      if (typeof fm.one_liner === 'string' && fm.one_liner) doc.oneLiner = fm.one_liner;
      if (typeof fm.map_fingerprint === 'string') doc.projectMap.fingerprint = fm.map_fingerprint;
      if (typeof fm.stack === 'string' && fm.stack) doc.projectMap.stackSummary = fm.stack;
      if (Array.isArray(fm.tags)) {
        doc.tags = fm.tags.filter((t): t is string => typeof t === 'string');
      }
    } catch {
      // keep defaults on malformed frontmatter
    }
  }

  // Focus
  const focusBlock = extractMarkedBlock(raw, 'focus');
  if (focusBlock) {
    const goalMatch = focusBlock.match(/^-\s*\*\*Goal\*\*:\s*(.+)$/m);
    const statusMatch = focusBlock.match(/^-\s*\*\*Status\*\*:\s*(.+)$/m);
    const blockersMatch = focusBlock.match(/^-\s*\*\*Blockers\*\*:\s*(.+)$/m);
    if (goalMatch?.[1]) doc.focus.goal = goalMatch[1].trim();
    if (statusMatch?.[1]) doc.focus.status = statusMatch[1].trim();
    if (blockersMatch?.[1] && blockersMatch[1].trim().toLowerCase() !== 'none') {
      doc.focus.blockers = blockersMatch[1]
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  // Project Map
  const mapBlock = extractMarkedBlock(raw, 'map');
  if (mapBlock) {
    const codeMatch = mapBlock.match(/```text\r?\n([\s\S]*?)\r?\n```/);
    if (codeMatch?.[1]) {
      doc.projectMap.tree = codeMatch[1].trim();
    }
    const stackMatch = mapBlock.match(/^-\s*\*\*Stack\*\*:\s*(.+)$/m);
    if (stackMatch?.[1]) {
      doc.projectMap.stackSummary = stackMatch[1].trim();
    }
  }

  // Decisions & Pitfalls
  const decBlock = extractMarkedBlock(raw, 'decisions');
  if (decBlock) {
    const items: DecisionItem[] = [];
    for (const line of decBlock.split(/\r?\n/)) {
      const m = line.match(/^-\s*\[([A-Za-z0-9_-]+)\]\s*\((decision|pitfall|constraint)\)\s*(.+?)(?:\s*`(\d{4}-\d{2}-\d{2})`)?$/);
      if (m && m[1] && m[2] && m[3]) {
        items.push({
          id: m[1],
          kind: m[2] as DecisionItem['kind'],
          text: m[3].trim(),
          updatedAt: m[4] ?? todayDate(),
        });
      }
    }
    doc.decisions = items;
  }

  // Next Steps
  const nextBlock = extractMarkedBlock(raw, 'next');
  if (nextBlock) {
    const steps: string[] = [];
    for (const line of nextBlock.split(/\r?\n/)) {
      const m = line.match(/^-\s*\[\s\]\s*(.+)$/);
      if (m?.[1]) steps.push(m[1].trim());
    }
    doc.nextSteps = steps;
  }

  // Rolling Sessions
  const sessBlock = extractMarkedBlock(raw, 'sessions');
  if (sessBlock) {
    const sessions: SessionLogEntry[] = [];
    for (const line of sessBlock.split(/\r?\n/)) {
      const m = line.match(/^-\s*`(\d{4}-\d{2}-\d{2})`\s*\|\s*(.+?)(?:\s*\|\s*files:\s*(.+))?$/);
      if (m && m[1] && m[2]) {
        const files = m[3]
          ? m[3]
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s && s !== 'none')
          : [];
        sessions.push({
          date: m[1],
          summary: m[2].trim(),
          files,
        });
      }
    }
    doc.rollingSessions = sessions;
  }

  // Linked Projects
  const linksBlock = extractMarkedBlock(raw, 'links');
  if (linksBlock) {
    const refs: LinkedProjectRef[] = [];
    for (const line of linksBlock.split(/\r?\n/)) {
      const m = line.match(
        /^-\s*\*\*([^*]+)\*\*\s*\((manual|sibling|dependency)\)\s*\|\s*`([^`]+)`\s*\|\s*(.+?)(?:\s*\|\s*kw:\s*(.+))?$/,
      );
      if (m && m[1] && m[2] && m[3] && m[4]) {
        refs.push({
          projectId: '',
          name: m[1].trim(),
          relation: m[2] as LinkedProjectRef['relation'],
          memoryPath: m[3].trim(),
          oneLiner: m[4].trim(),
          keywords: m[5]
            ? m[5]
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean)
            : [],
        });
      }
    }
    doc.linkedProjects = refs;
  }

  return doc;
}

export function loadMemoryDocument(workspace: ResolvedWorkspace): {
  doc: MemoryDocument;
  existed: boolean;
} {
  if (!fs.existsSync(workspace.memoryPath)) {
    return { doc: createEmptyDocument(workspace), existed: false };
  }
  const raw = fs.readFileSync(workspace.memoryPath, 'utf8');
  const doc = parseMemoryMarkdown(raw, workspace);
  // Keep workspace path & branch fresh
  doc.rootPath = workspace.rootPath;
  doc.workspaceKind = workspace.kind;
  if (workspace.gitBranch) doc.gitBranch = workspace.gitBranch;
  return { doc, existed: true };
}

export function archiveOverflowEntries(
  projectId: string,
  overflowSessions: SessionLogEntry[],
  overflowDecisions: DecisionItem[],
): string | null {
  if (overflowSessions.length === 0 && overflowDecisions.length === 0) {
    return null;
  }
  const ym = todayDate().slice(0, 7);
  const archivePath = path.join(getMemoryHome(), 'archives', projectId, `${ym}.md`);
  ensureDir(path.dirname(archivePath));

  const chunks: string[] = [];
  if (!fs.existsSync(archivePath)) {
    chunks.push(`# Project Memory Cold Archive (${ym})\n`);
  }
  chunks.push(`\n## Archived ${isoNow()}`);
  for (const s of overflowSessions) {
    const filesPart = s.files.length > 0 ? ` | files: ${s.files.join(', ')}` : '';
    chunks.push(`- [session] \`${s.date}\` | ${s.summary}${filesPart}`);
  }
  for (const d of overflowDecisions) {
    chunks.push(`- [${d.id}] (${d.kind}) ${d.text} \`${d.updatedAt}\``);
  }
  fs.appendFileSync(archivePath, `${chunks.join('\n')}\n`, 'utf8');
  return archivePath;
}

export function applyMemoryPatch(
  doc: MemoryDocument,
  patch: MemoryPatch,
  config: MemoryConfig,
): {
  doc: MemoryDocument;
  archivedSessionsCount: number;
  archivedDecisionsCount: number;
} {
  const next: MemoryDocument = {
    ...doc,
    updatedAt: isoNow(),
    tags: [...doc.tags],
    focus: {
      ...doc.focus,
      blockers: [...doc.focus.blockers],
    },
    projectMap: { ...doc.projectMap },
    decisions: doc.decisions.map((d) => ({ ...d })),
    nextSteps: [...doc.nextSteps],
    rollingSessions: doc.rollingSessions.map((s) => ({ ...s, files: [...s.files] })),
    linkedProjects: doc.linkedProjects.map((l) => ({ ...l, keywords: [...l.keywords] })),
  };

  if (patch.oneLiner && patch.oneLiner.trim()) {
    next.oneLiner = patch.oneLiner.trim().slice(0, 140);
  }
  if (patch.tags && patch.tags.length > 0) {
    next.tags = uniqueStrings([...next.tags, ...patch.tags]).slice(0, 10);
  }
  if (patch.focus) {
    if (patch.focus.goal && patch.focus.goal.trim()) {
      next.focus.goal = patch.focus.goal.trim().slice(0, 260);
    }
    if (patch.focus.status && patch.focus.status.trim()) {
      next.focus.status = patch.focus.status.trim().slice(0, 120);
    }
    if (patch.focus.blockers) {
      next.focus.blockers = uniqueStrings(patch.focus.blockers).slice(0, 5);
    }
  }

  // Decisions / pitfalls merge with supersede & dedup
  if (patch.removeDecisionIds && patch.removeDecisionIds.length > 0) {
    const rmSet = new Set(patch.removeDecisionIds.map((id) => id.toLowerCase()));
    next.decisions = next.decisions.filter((d) => !rmSet.has(d.id.toLowerCase()));
  }

  if (patch.addDecisions && patch.addDecisions.length > 0) {
    for (const incoming of patch.addDecisions) {
      const text = incoming.text?.trim();
      if (!text) continue;
      const kind = incoming.kind ?? 'decision';
      if (incoming.supersedesId) {
        const sup = incoming.supersedesId.toLowerCase();
        next.decisions = next.decisions.filter((d) => d.id.toLowerCase() !== sup);
      }
      const existingIdx = next.decisions.findIndex(
        (d) =>
          (incoming.id && d.id.toLowerCase() === incoming.id.toLowerCase()) ||
          d.text.toLowerCase() === text.toLowerCase(),
      );
      const assignedId =
        incoming.id?.trim() ||
        `${kind === 'pitfall' ? 'P' : kind === 'constraint' ? 'C' : 'D'}${nextDecisionNumber(next.decisions, kind)}`;
      const item: DecisionItem = {
        id: assignedId,
        kind,
        text: text.slice(0, 220),
        updatedAt: todayDate(),
      };
      if (existingIdx >= 0) {
        next.decisions[existingIdx] = item;
      } else {
        next.decisions.unshift(item);
      }
    }
  }

  // Next steps update
  if (patch.nextSteps) {
    next.nextSteps = uniqueStrings(patch.nextSteps).slice(0, config.maxNextSteps);
  }
  if (patch.completeNextSteps && patch.completeNextSteps.length > 0) {
    const doneTokens = patch.completeNextSteps.map((s) => s.trim().toLowerCase()).filter(Boolean);
    next.nextSteps = next.nextSteps.filter(
      (step) => !doneTokens.some((tok) => step.toLowerCase().includes(tok)),
    );
  }
  if (patch.addNextSteps && patch.addNextSteps.length > 0) {
    next.nextSteps = uniqueStrings([...patch.addNextSteps, ...next.nextSteps]).slice(
      0,
      config.maxNextSteps,
    );
  }

  // Rolling sessions FIFO
  if (patch.sessionSummary && patch.sessionSummary.trim()) {
    const summary = patch.sessionSummary.trim().replace(/\s+/g, ' ').slice(0, 220);
    const files = uniqueStrings(patch.touchedFiles ?? []).slice(0, 5);
    const date = todayDate();
    // Deduplicate identical latest entry
    const top = next.rollingSessions[0];
    if (top && top.date === date && top.summary.toLowerCase() === summary.toLowerCase()) {
      top.files = uniqueStrings([...top.files, ...files]).slice(0, 5);
    } else {
      next.rollingSessions.unshift({ date, summary, files });
    }
  }

  // Trim & archive overflow
  const overflowDecisions =
    next.decisions.length > config.maxDecisions
      ? next.decisions.splice(config.maxDecisions)
      : [];
  const overflowSessions =
    next.rollingSessions.length > config.maxRollingSessions
      ? next.rollingSessions.splice(config.maxRollingSessions)
      : [];

  archiveOverflowEntries(next.projectId, overflowSessions, overflowDecisions);

  return {
    doc: next,
    archivedSessionsCount: overflowSessions.length,
    archivedDecisionsCount: overflowDecisions.length,
  };
}

function nextDecisionNumber(items: DecisionItem[], kind: DecisionItem['kind']): number {
  const prefix = kind === 'pitfall' ? 'P' : kind === 'constraint' ? 'C' : 'D';
  let max = 0;
  for (const item of items) {
    if (item.id.startsWith(prefix)) {
      const n = Number(item.id.slice(prefix.length));
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max + 1;
}

function renderSectionBody(doc: MemoryDocument, key: MemorySectionKey, config: MemoryConfig): string {
  switch (key) {
    case 'focus': {
      const blockers = doc.focus.blockers.length > 0 ? doc.focus.blockers.join('; ') : 'none';
      const body = [
        `- **Goal**: ${doc.focus.goal}`,
        `- **Status**: ${doc.focus.status}`,
        `- **Blockers**: ${blockers}`,
      ].join('\n');
      return truncateToTokenBudget(body, config.budgets.focusTokens);
    }
    case 'map': {
      const treeTrimmed = truncateToTokenBudget(doc.projectMap.tree, Math.max(80, config.budgets.mapTokens - 25));
      return [`- **Stack**: ${doc.projectMap.stackSummary}`, '```text', treeTrimmed, '```'].join('\n');
    }
    case 'decisions': {
      if (doc.decisions.length === 0) {
        return '- (none recorded yet)';
      }
      const body = doc.decisions
        .map((d) => `- [${d.id}] (${d.kind}) ${d.text} \`${d.updatedAt}\``)
        .join('\n');
      return truncateToTokenBudget(body, config.budgets.decisionsTokens);
    }
    case 'next': {
      if (doc.nextSteps.length === 0) {
        return '- [ ] Define next milestone';
      }
      const body = doc.nextSteps.map((s) => `- [ ] ${s}`).join('\n');
      return truncateToTokenBudget(body, config.budgets.nextTokens);
    }
    case 'sessions': {
      if (doc.rollingSessions.length === 0) {
        return '- (no sessions recorded yet)';
      }
      const body = doc.rollingSessions
        .map((s) => {
          const filesStr = s.files.length > 0 ? s.files.join(', ') : 'none';
          return `- \`${s.date}\` | ${s.summary} | files: ${filesStr}`;
        })
        .join('\n');
      return truncateToTokenBudget(body, config.budgets.sessionsTokens);
    }
    case 'links': {
      if (doc.linkedProjects.length === 0) {
        return '- (no linked projects yet — run `mem link <path>` to connect related workspaces)';
      }
      const body = doc.linkedProjects
        .map((ref) => {
          const kw = ref.keywords.length > 0 ? ` | kw: ${ref.keywords.slice(0, 5).join(', ')}` : '';
          return `- **${ref.name}** (${ref.relation}) | \`${ref.memoryPath}\` | ${ref.oneLiner}${kw}`;
        })
        .join('\n');
      return truncateToTokenBudget(body, config.budgets.linksTokens);
    }
  }
}

export function renderMemoryMarkdown(doc: MemoryDocument, config: MemoryConfig): string {
  const frontmatterObj = {
    schema: 'project-memory/v1',
    authority: 'workspace-ssot',
    project_id: doc.projectId,
    project_name: doc.projectName,
    workspace_kind: doc.workspaceKind,
    git_branch: doc.gitBranch,
    stack: doc.projectMap.stackSummary,
    map_fingerprint: doc.projectMap.fingerprint,
    one_liner: doc.oneLiner,
    tags: doc.tags,
    updated_at: doc.updatedAt,
  };

  const frontmatter = `---\n${YAML.stringify(frontmatterObj).trim()}\n---`;
  const sectionOrder: MemorySectionKey[] = ['focus', 'map', 'decisions', 'next', 'sessions', 'links'];

  const blocks = sectionOrder.map((key) => {
    const meta = SECTION_MARKERS[key];
    const body = renderSectionBody(doc, key, config);
    return `${meta.heading}\n${meta.start}\n${body}\n${meta.end}`;
  });

  return [
    frontmatter,
    '',
    `# Project Memory — ${doc.projectName}`,
    '',
    '> Auto-maintained cross-conversation working memory (SSOT for this project). Use `/memoff` to skip reading in a chat (writes still happen).',
    '',
    ...blocks.flatMap((b) => [b, '']),
  ].join('\n');
}

export function saveMemoryDocument(
  workspace: ResolvedWorkspace,
  doc: MemoryDocument,
  config: MemoryConfig,
): { rendered: string; estimatedTokens: number } {
  const rendered = renderMemoryMarkdown(doc, config);
  atomicWriteFile(workspace.memoryPath, rendered);
  return { rendered, estimatedTokens: estimateTokens(rendered) };
}

/**
 * Compiles a priority-budgeted view of MEMORY.md for prompt injection.
 * Priority order: focus > decisions > next > map > sessions > links.
 */
export function renderBudgetedInjectionView(
  doc: MemoryDocument,
  config: MemoryConfig,
  overrideBudgetTokens?: number,
): { text: string; estimatedTokens: number } {
  const maxBudget = overrideBudgetTokens ?? config.budgets.totalTokens;
  const header = `Project: ${doc.projectName} (${doc.workspaceKind}, branch: ${doc.gitBranch})\nSummary: ${doc.oneLiner}`;
  const priorityOrder: MemorySectionKey[] = ['focus', 'decisions', 'next', 'map', 'sessions', 'links'];

  const pieces: string[] = [header];
  let used = estimateTokens(header);

  for (const key of priorityOrder) {
    const remaining = maxBudget - used;
    if (remaining < 35) break;
    const heading = SECTION_MARKERS[key].heading;
    const rawBody = renderSectionBody(doc, key, config);
    const block = `${heading}\n${rawBody}`;
    const cost = estimateTokens(block);
    if (cost <= remaining) {
      pieces.push(block);
      used += cost;
    } else {
      const trimmed = `${heading}\n${truncateToTokenBudget(rawBody, Math.max(25, remaining - 8))}`;
      pieces.push(trimmed);
      used += estimateTokens(trimmed);
      break;
    }
  }

  const text = pieces.join('\n\n');
  return { text, estimatedTokens: estimateTokens(text) };
}

/**
 * Extracts only selected sections from any MEMORY.md (0-token progressive slicing for cross-project links).
 */
export function extractMemorySections(
  doc: MemoryDocument,
  sections: MemorySectionKey[],
  config: MemoryConfig,
  maxTokens?: number,
): { text: string; estimatedTokens: number } {
  const budget = maxTokens ?? config.budgets.linkedSliceTokens;
  const uniqueSections: MemorySectionKey[] = [];
  for (const s of sections) {
    if (!uniqueSections.includes(s)) uniqueSections.push(s);
  }
  const perSectionBudget = Math.max(60, Math.floor(budget / Math.max(1, uniqueSections.length)));

  const parts: string[] = [
    `Linked Project: ${doc.projectName} (${doc.oneLiner})`,
    `Memory Path: ${path.resolve(doc.rootPath, config.memoryFileName)}`,
  ];

  for (const key of uniqueSections) {
    const body = renderSectionBody(doc, key, config);
    parts.push(`${SECTION_MARKERS[key].heading}\n${truncateToTokenBudget(body, perSectionBudget)}`);
  }

  const finalText = truncateToTokenBudget(parts.join('\n\n'), budget);
  return { text: finalText, estimatedTokens: estimateTokens(finalText) };
}
