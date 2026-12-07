import fs from 'node:fs';
import path from 'node:path';
import type {
  LinkedProjectRef,
  MemoryConfig,
  MemoryDocument,
  MemorySectionKey,
  ProjectRegistry,
  RegistryEntry,
  ResolvedWorkspace,
} from './types.js';
import {
  atomicWriteFile,
  getMemoryHome,
  isoNow,
  normalizeKeyPath,
  readJsonSafe,
  uniqueStrings,
} from './utils.js';

export function getRegistryPath(): string {
  return path.join(getMemoryHome(), 'registry.json');
}

export function loadRegistry(): ProjectRegistry {
  const existing = readJsonSafe<ProjectRegistry>(getRegistryPath());
  if (existing && typeof existing === 'object' && existing.projects) {
    return {
      version: existing.version ?? 1,
      updatedAt: existing.updatedAt ?? isoNow(),
      projects: existing.projects,
      manualLinks: existing.manualLinks ?? {},
    };
  }
  return {
    version: 1,
    updatedAt: isoNow(),
    projects: {},
    manualLinks: {},
  };
}

export function saveRegistry(registry: ProjectRegistry): void {
  registry.updatedAt = isoNow();
  atomicWriteFile(getRegistryPath(), JSON.stringify(registry, null, 2));
}

function collectAvailableSections(doc: MemoryDocument): MemorySectionKey[] {
  const sections: MemorySectionKey[] = ['focus', 'map'];
  if (doc.decisions.length > 0) sections.push('decisions');
  if (doc.nextSteps.length > 0) sections.push('next');
  if (doc.rollingSessions.length > 0) sections.push('sessions');
  if (doc.linkedProjects.length > 0) sections.push('links');
  return sections;
}

export function upsertRegistryProject(
  workspace: ResolvedWorkspace,
  doc: MemoryDocument,
  extraKeywords: string[] = [],
): ProjectRegistry {
  const registry = loadRegistry();
  const baseKeywords = [
    workspace.projectName,
    workspace.projectName.replace(/[_-]+/g, ' '),
    ...doc.tags,
    ...extraKeywords,
  ];

  const entry: RegistryEntry = {
    projectId: workspace.projectId,
    name: workspace.projectName,
    workspaceKind: workspace.kind,
    rootPath: path.resolve(workspace.rootPath),
    memoryPath: path.resolve(workspace.memoryPath),
    oneLiner: doc.oneLiner,
    keywords: uniqueStrings(baseKeywords).slice(0, 16),
    tags: uniqueStrings(doc.tags).slice(0, 10),
    availableSections: collectAvailableSections(doc),
    updatedAt: doc.updatedAt || isoNow(),
  };

  registry.projects[workspace.projectId] = entry;
  saveRegistry(registry);
  return registry;
}

export function findRegistryEntry(registry: ProjectRegistry, query: string): RegistryEntry | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  if (registry.projects[trimmed]) {
    return registry.projects[trimmed]!;
  }

  const normPath = normalizeKeyPath(trimmed);
  const lower = trimmed.toLowerCase();

  for (const entry of Object.values(registry.projects)) {
    if (
      entry.name.toLowerCase() === lower ||
      normalizeKeyPath(entry.rootPath) === normPath ||
      normalizeKeyPath(entry.memoryPath) === normPath
    ) {
      return entry;
    }
  }

  // Fuzzy prefix/substring match on project name
  for (const entry of Object.values(registry.projects)) {
    if (entry.name.toLowerCase().includes(lower)) {
      return entry;
    }
  }
  return null;
}

export function addManualLink(
  sourceProjectId: string,
  targetProjectId: string,
  bidirectional = true,
): ProjectRegistry {
  const registry = loadRegistry();
  if (sourceProjectId === targetProjectId) return registry;

  const list = new Set(registry.manualLinks[sourceProjectId] ?? []);
  list.add(targetProjectId);
  registry.manualLinks[sourceProjectId] = [...list];

  if (bidirectional) {
    const rev = new Set(registry.manualLinks[targetProjectId] ?? []);
    rev.add(sourceProjectId);
    registry.manualLinks[targetProjectId] = [...rev];
  }

  saveRegistry(registry);
  return registry;
}

export function removeManualLink(
  sourceProjectId: string,
  targetProjectId: string,
  bidirectional = true,
): ProjectRegistry {
  const registry = loadRegistry();
  if (registry.manualLinks[sourceProjectId]) {
    registry.manualLinks[sourceProjectId] = registry.manualLinks[sourceProjectId]!.filter(
      (id) => id !== targetProjectId,
    );
  }
  if (bidirectional && registry.manualLinks[targetProjectId]) {
    registry.manualLinks[targetProjectId] = registry.manualLinks[targetProjectId]!.filter(
      (id) => id !== sourceProjectId,
    );
  }
  saveRegistry(registry);
  return registry;
}

/**
 * Computes the compact L0 linked-project index for a workspace (0-token).
 * Combines explicit manual links, local file/link dependency targets, and sibling directories.
 */
export function resolveLinkedProjects(
  workspace: ResolvedWorkspace,
  config: MemoryConfig,
  dependencyRefs: string[] = [],
): LinkedProjectRef[] {
  const registry = loadRegistry();
  const byId = new Map<string, LinkedProjectRef>();

  // 1. Manual links (highest priority)
  const manualIds = registry.manualLinks[workspace.projectId] ?? [];
  for (const targetId of manualIds) {
    const entry = registry.projects[targetId];
    if (!entry || entry.projectId === workspace.projectId) continue;
    if (!fs.existsSync(entry.memoryPath)) continue;
    byId.set(entry.projectId, {
      projectId: entry.projectId,
      name: entry.name,
      memoryPath: entry.memoryPath,
      oneLiner: entry.oneLiner,
      relation: 'manual',
      keywords: entry.keywords.slice(0, 6),
    });
  }

  // 2. Local dependency links
  const depNormSet = new Set(dependencyRefs.map((d) => normalizeKeyPath(d)));
  for (const entry of Object.values(registry.projects)) {
    if (entry.projectId === workspace.projectId || byId.has(entry.projectId)) continue;
    if (!fs.existsSync(entry.memoryPath)) continue;
    if (depNormSet.has(normalizeKeyPath(entry.rootPath))) {
      byId.set(entry.projectId, {
        projectId: entry.projectId,
        name: entry.name,
        memoryPath: entry.memoryPath,
        oneLiner: entry.oneLiner,
        relation: 'dependency',
        keywords: entry.keywords.slice(0, 6),
      });
    }
  }

  // 3. Sibling discovery (same parent directory, e.g., PluginWork/Project_criterion & PluginWork/Project_Memory)
  if (config.autoDiscoverSiblingLinks && workspace.kind !== 'general-inbox') {
    const parentNorm = normalizeKeyPath(path.dirname(workspace.rootPath));
    for (const entry of Object.values(registry.projects)) {
      if (entry.projectId === workspace.projectId || byId.has(entry.projectId)) continue;
      if (entry.workspaceKind === 'general-inbox') continue;
      if (!fs.existsSync(entry.memoryPath)) continue;
      if (normalizeKeyPath(path.dirname(entry.rootPath)) === parentNorm) {
        byId.set(entry.projectId, {
          projectId: entry.projectId,
          name: entry.name,
          memoryPath: entry.memoryPath,
          oneLiner: entry.oneLiner,
          relation: 'sibling',
          keywords: entry.keywords.slice(0, 6),
        });
      }
    }
  }

  return [...byId.values()].slice(0, 8);
}
