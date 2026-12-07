import path from 'node:path';
import type {
  LinkedSlice,
  MemoryConfig,
  MemoryDocument,
  MemoryEvent,
  MemoryOutcome,
  MemoryPatch,
  MemorySectionKey,
  ResolvedWorkspace,
} from './types.js';
import { loadConfig } from './config.js';
import { buildClientConflictGuardPrompt, wrapWithAuthorityEnvelope, type ClientProtocolKind } from './conflict.js';
import { distillViaSmallLlm, parseMemoryPatchFromText, spawnBackgroundDistiller } from './distiller.js';
import {
  applyMemoryPatch,
  loadMemoryDocument,
  renderBudgetedInjectionView,
  saveMemoryDocument,
} from './markdown.js';
import {
  addManualLink,
  findRegistryEntry,
  loadRegistry,
  removeManualLink,
  resolveLinkedProjects,
  upsertRegistryProject,
} from './registry.js';
import { fetchLinkedProjectSection, routeLinkedProjectSlices } from './router.js';
import { checkHookReentrancy, loadSessionState, saveSessionState } from './session.js';
import { extractTranscriptInsights } from './transcript.js';
import { buildCompactProjectMap } from './tree.js';
import { estimateTokens, isoNow, parseMemDirective, uniqueStrings } from './utils.js';
import { applyGitTrackMode, collectGitRecentActivity, resolveWorkspace } from './workspace.js';

export interface MemoryEngineOptions {
  cliEntryPath?: string;
  configOverride?: Partial<MemoryConfig>;
}

export class MemoryEngine {
  private readonly cliEntryPath?: string;

  constructor(options?: MemoryEngineOptions) {
    this.cliEntryPath = options?.cliEntryPath;
  }

  resolve(cwd?: string): { workspace: ResolvedWorkspace; config: MemoryConfig } {
    const baseConfig = loadConfig(cwd);
    const workspace = resolveWorkspace(cwd, baseConfig);
    const config = loadConfig(workspace.rootPath);
    return { workspace, config };
  }

  /**
   * 0-Token deterministic sync: refreshes compact project map (fingerprint-cached),
   * git metadata, local exclude guard, global registry, and linked project index.
   */
  syncProject(
    cwd?: string,
    extraPatch?: MemoryPatch,
    options?: { forceWrite?: boolean },
  ): {
    workspace: ResolvedWorkspace;
    doc: MemoryDocument;
    updated: boolean;
    archivedSessionsCount: number;
    estimatedTokens: number;
  } {
    const { workspace, config } = this.resolve(cwd);
    applyGitTrackMode(workspace, config.gitTrackMode, config.memoryFileName);

    const { doc: loadedDoc, existed } = loadMemoryDocument(workspace);
    const mapSnapshot = buildCompactProjectMap(workspace.rootPath, config);
    const gitInfo = workspace.isGitRepo ? collectGitRecentActivity(workspace.rootPath) : null;

    let doc = loadedDoc;
    let changed = !existed;

    if (doc.projectMap.fingerprint !== mapSnapshot.fingerprint) {
      doc.projectMap = {
        fingerprint: mapSnapshot.fingerprint,
        tree: mapSnapshot.tree,
        stackSummary: mapSnapshot.stackSummary,
      };
      changed = true;
    }

    if (gitInfo && doc.gitBranch !== gitInfo.branch) {
      doc.gitBranch = gitInfo.branch;
      changed = true;
    }

    let archivedSessionsCount = 0;
    if (extraPatch && Object.keys(extraPatch).length > 0) {
      const merged = applyMemoryPatch(doc, extraPatch, config);
      doc = merged.doc;
      archivedSessionsCount = merged.archivedSessionsCount;
      changed = true;
    }

    // Update registry first so sibling/link discovery sees current project
    upsertRegistryProject(workspace, doc, mapSnapshot.detectedKeywords);

    const linked = resolveLinkedProjects(workspace, config, mapSnapshot.dependencyRefs);
    const prevLinksSig = JSON.stringify(doc.linkedProjects);
    const nextLinksSig = JSON.stringify(linked);
    if (prevLinksSig !== nextLinksSig) {
      doc.linkedProjects = linked;
      changed = true;
    }

    let estimatedTokens = 0;
    if (changed || options?.forceWrite) {
      doc.updatedAt = isoNow();
      const saved = saveMemoryDocument(workspace, doc, config);
      estimatedTokens = saved.estimatedTokens;
      upsertRegistryProject(workspace, doc, mapSnapshot.detectedKeywords);
    } else {
      estimatedTokens = renderBudgetedInjectionView(doc, config).estimatedTokens;
    }

    return {
      workspace,
      doc,
      updated: changed || Boolean(options?.forceWrite),
      archivedSessionsCount,
      estimatedTokens,
    };
  }

  commitPatch(
    cwd: string | undefined,
    patch: MemoryPatch,
    sessionId?: string,
  ): {
    workspace: ResolvedWorkspace;
    doc: MemoryDocument;
    archivedSessionsCount: number;
    estimatedTokens: number;
  } {
    const res = this.syncProject(cwd, patch, { forceWrite: true });
    if (sessionId) {
      const state = loadSessionState(sessionId, res.workspace);
      state.committedInTurn = true;
      saveSessionState(state);
    }
    return res;
  }

  readBudgetedMemory(
    cwd?: string,
    options?: { budgetTokens?: number; promptForLinkRouting?: string; sessionId?: string; force?: boolean },
  ): {
    workspace: ResolvedWorkspace;
    doc: MemoryDocument;
    readSuppressed: boolean;
    envelope: string;
    linkedSlices: LinkedSlice[];
    estimatedTokens: number;
  } {
    const { workspace, config } = this.resolve(cwd);
    const state = options?.sessionId ? loadSessionState(options.sessionId, workspace) : null;

    if (state?.readSuppressed && !options?.force) {
      const { doc } = loadMemoryDocument(workspace);
      return {
        workspace,
        doc,
        readSuppressed: true,
        envelope: '',
        linkedSlices: [],
        estimatedTokens: 0,
      };
    }

    const synced = this.syncProject(cwd);
    const view = renderBudgetedInjectionView(synced.doc, config, options?.budgetTokens);
    const linkedSlices = options?.promptForLinkRouting
      ? routeLinkedProjectSlices({
          prompt: options.promptForLinkRouting,
          currentWorkspace: workspace,
          linkedProjects: synced.doc.linkedProjects,
          alreadyInjectedKeys: state?.injectedLinkedSlices ?? [],
          config,
        })
      : [];

    const envelope = wrapWithAuthorityEnvelope({
      workspace,
      doc: synced.doc,
      body: view.text,
      linkedSlices,
      config,
    });

    return {
      workspace,
      doc: synced.doc,
      readSuppressed: false,
      envelope,
      linkedSlices,
      estimatedTokens: estimateTokens(envelope),
    };
  }

  linkProject(
    cwd: string | undefined,
    targetPathOrQuery: string,
    bidirectional = true,
  ): {
    source: ResolvedWorkspace;
    targetName: string;
    targetMemoryPath: string;
  } {
    const sourceSynced = this.syncProject(cwd);
    const registry = loadRegistry();
    let targetEntry = findRegistryEntry(registry, targetPathOrQuery);

    if (!targetEntry) {
      // Treat as a directory path and initialize/index it on the fly
      const resolvedTargetDir = path.resolve(cwd ?? process.cwd(), targetPathOrQuery);
      const targetSynced = this.syncProject(resolvedTargetDir);
      targetEntry = loadRegistry().projects[targetSynced.workspace.projectId] ?? null;
    }

    if (!targetEntry) {
      throw new Error(`Unable to resolve target project: ${targetPathOrQuery}`);
    }

    addManualLink(sourceSynced.workspace.projectId, targetEntry.projectId, bidirectional);
    this.syncProject(sourceSynced.workspace.rootPath, undefined, { forceWrite: true });
    if (bidirectional) {
      this.syncProject(targetEntry.rootPath, undefined, { forceWrite: true });
    }

    return {
      source: sourceSynced.workspace,
      targetName: targetEntry.name,
      targetMemoryPath: targetEntry.memoryPath,
    };
  }

  unlinkProject(
    cwd: string | undefined,
    targetPathOrQuery: string,
    bidirectional = true,
  ): { removed: boolean; targetName?: string } {
    const { workspace } = this.resolve(cwd);
    const registry = loadRegistry();
    const targetEntry = findRegistryEntry(registry, targetPathOrQuery);
    if (!targetEntry) return { removed: false };

    removeManualLink(workspace.projectId, targetEntry.projectId, bidirectional);
    this.syncProject(workspace.rootPath, undefined, { forceWrite: true });
    if (bidirectional) {
      this.syncProject(targetEntry.rootPath, undefined, { forceWrite: true });
    }
    return { removed: true, targetName: targetEntry.name };
  }

  fetchLinkedSection(
    cwd: string | undefined,
    projectQuery: string,
    sections: MemorySectionKey[],
    maxTokens?: number,
  ): LinkedSlice | null {
    const { config } = this.resolve(cwd);
    const registry = loadRegistry();
    const entry = findRegistryEntry(registry, projectQuery);
    if (!entry) return null;
    return fetchLinkedProjectSection({
      targetMemoryPath: entry.memoryPath,
      targetProjectId: entry.projectId,
      targetProjectName: entry.name,
      sections,
      config,
      maxTokens,
    });
  }

  exportForClient(
    cwd: string | undefined,
    client: ClientProtocolKind,
    options?: { budgetTokens?: number; includeGuard?: boolean; lang?: 'zh' | 'en' },
  ): {
    workspace: ResolvedWorkspace;
    payload: string;
    estimatedTokens: number;
  } {
    const read = this.readBudgetedMemory(cwd, {
      budgetTokens: options?.budgetTokens,
      force: true,
    });
    const parts: string[] = [];
    if (options?.includeGuard !== false) {
      parts.push(buildClientConflictGuardPrompt(client, options?.lang ?? 'zh'));
      parts.push('');
    }
    parts.push(read.envelope);
    const payload = parts.join('\n');
    return {
      workspace: read.workspace,
      payload,
      estimatedTokens: estimateTokens(payload),
    };
  }

  ingestFromText(
    cwd: string | undefined,
    rawText: string,
  ): {
    workspace: ResolvedWorkspace;
    applied: boolean;
    patch: MemoryPatch | null;
    archivedSessionsCount: number;
  } {
    const parsed = parseMemoryPatchFromText(rawText);
    if (parsed) {
      const res = this.commitPatch(cwd, parsed);
      return {
        workspace: res.workspace,
        applied: true,
        patch: parsed,
        archivedSessionsCount: res.archivedSessionsCount,
      };
    }

    // Fallback: treat plain text summary as a concise rolling session entry
    const trimmed = rawText.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      const { workspace } = this.resolve(cwd);
      return { workspace, applied: false, patch: null, archivedSessionsCount: 0 };
    }
    const fallbackPatch: MemoryPatch = {
      sessionSummary: trimmed.slice(0, 200),
    };
    const res = this.commitPatch(cwd, fallbackPatch);
    return {
      workspace: res.workspace,
      applied: true,
      patch: fallbackPatch,
      archivedSessionsCount: res.archivedSessionsCount,
    };
  }

  async runBackgroundDistill(cwd: string | undefined, transcriptPath?: string): Promise<boolean> {
    const { workspace, config } = this.resolve(cwd);
    const { doc } = loadMemoryDocument(workspace);
    const insights = extractTranscriptInsights(transcriptPath);
    if (insights.userMessages.length === 0 && insights.mentionedFiles.length === 0) {
      return false;
    }
    const patch = await distillViaSmallLlm({ doc, insights, config });
    if (!patch) return false;
    this.syncProject(workspace.rootPath, patch, { forceWrite: true });
    return true;
  }

  /**
   * Main lifecycle event entrypoint (used by Antigravity, Claude Code, and Criterion bridge).
   */
  handleEvent(event: MemoryEvent): MemoryOutcome {
    const startedAt = Date.now();
    const { workspace, config } = this.resolve(event.cwd);

    // Reentrancy guard prevents infinite hook recursion
    const loopCheck = checkHookReentrancy(config.maxHookDepth);
    if (loopCheck.isLoop) {
      return {
        host: event.host,
        event: event.event,
        workspace,
        action: 'allow',
        readSuppressed: false,
        injectedContext: '',
        linkedSlices: [],
        memoryUpdated: false,
        archivedSessionsCount: 0,
        backgroundDistillSpawned: false,
        estimatedTokensInjected: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const session = loadSessionState(event.sessionId, workspace);

    // 1. SessionStart: passive warm-up only (do NOT inject here so /memoff in first user message works cleanly)
    if (event.event === 'session_start') {
      saveSessionState(session);
      return {
        host: event.host,
        event: event.event,
        workspace,
        action: 'allow',
        readSuppressed: session.readSuppressed,
        injectedContext: '',
        linkedSlices: [],
        memoryUpdated: false,
        archivedSessionsCount: 0,
        backgroundDistillSpawned: false,
        estimatedTokensInjected: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    // 2. PostToolUse: 0-token file/command tracking
    if (event.event === 'post_tool_use') {
      if (event.filePaths && event.filePaths.length > 0) {
        const rels = event.filePaths.map((p) => {
          const rel = path.relative(workspace.rootPath, path.resolve(workspace.rootPath, p));
          return rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : p;
        });
        session.editedFiles = uniqueStrings([...session.editedFiles, ...rels]);
      }
      if (event.command) {
        session.commandsRun = uniqueStrings([...session.commandsRun, event.command.slice(0, 120)]);
      }
      saveSessionState(session);
      return {
        host: event.host,
        event: event.event,
        workspace,
        action: 'allow',
        readSuppressed: session.readSuppressed,
        injectedContext: '',
        linkedSlices: [],
        memoryUpdated: false,
        archivedSessionsCount: 0,
        backgroundDistillSpawned: false,
        estimatedTokensInjected: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    // 3. UserPrompt (PreInvocation / UserPromptSubmit): /memoff gate + first-turn budgeted read + 0-token cross-project slicing
    if (event.event === 'user_prompt') {
      const { directive, cleanedPrompt } = parseMemDirective(event.userPrompt);
      if (cleanedPrompt) {
        const last = session.userPrompts[session.userPrompts.length - 1];
        if (last !== cleanedPrompt) {
          session.userPrompts.push(cleanedPrompt.slice(0, 300));
          // New user prompt begins a new turn -> reset per-turn commit flags
          session.committedInTurn = false;
          session.stopPromptCount = 0;
        }
      }

      if (directive === 'memoff') {
        session.readSuppressed = true;
        session.writeEnabled = true;
        saveSessionState(session);
        return {
          host: event.host,
          event: event.event,
          workspace,
          action: 'allow',
          readSuppressed: true,
          memCommand: 'memoff',
          injectedContext: '',
          userNotice: 'Project_Memory: `/memoff` 已生效 — 本对话不读取项目历史记忆，但对话结束仍会自动保存记忆。',
          linkedSlices: [],
          memoryUpdated: false,
          archivedSessionsCount: 0,
          backgroundDistillSpawned: false,
          estimatedTokensInjected: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      if (directive === 'memon') {
        session.readSuppressed = false;
      }

      if (session.readSuppressed) {
        saveSessionState(session);
        return {
          host: event.host,
          event: event.event,
          workspace,
          action: 'allow',
          readSuppressed: true,
          injectedContext: '',
          linkedSlices: [],
          memoryUpdated: false,
          archivedSessionsCount: 0,
          backgroundDistillSpawned: false,
          estimatedTokensInjected: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      // First turn injection (or recovery after /memon)
      if (!session.memoryInjected) {
        const synced = this.syncProject(workspace.rootPath);
        const view = renderBudgetedInjectionView(synced.doc, config);
        const linkedSlices = routeLinkedProjectSlices({
          prompt: cleanedPrompt,
          currentWorkspace: workspace,
          linkedProjects: synced.doc.linkedProjects,
          alreadyInjectedKeys: session.injectedLinkedSlices,
          config,
        });

        const envelope = wrapWithAuthorityEnvelope({
          workspace,
          doc: synced.doc,
          body: view.text,
          linkedSlices,
          config,
        });

        session.memoryInjected = true;
        for (const s of linkedSlices) {
          session.injectedLinkedSlices.push(`${s.projectId}:${s.sections.join(',')}`);
        }
        saveSessionState(session);

        return {
          host: event.host,
          event: event.event,
          workspace,
          action: 'inject',
          readSuppressed: false,
          memCommand: directive,
          injectedContext: envelope,
          linkedSlices,
          memoryUpdated: synced.updated,
          archivedSessionsCount: synced.archivedSessionsCount,
          backgroundDistillSpawned: false,
          estimatedTokensInjected: estimateTokens(envelope),
          durationMs: Date.now() - startedAt,
        };
      }

      // Subsequent turn: stay 0-token quiet UNLESS the user references a newly matched linked project
      const { doc } = loadMemoryDocument(workspace);
      const linkedSlices = routeLinkedProjectSlices({
        prompt: cleanedPrompt,
        currentWorkspace: workspace,
        linkedProjects: doc.linkedProjects,
        alreadyInjectedKeys: session.injectedLinkedSlices,
        config,
      });

      if (linkedSlices.length === 0) {
        saveSessionState(session);
        return {
          host: event.host,
          event: event.event,
          workspace,
          action: 'allow',
          readSuppressed: false,
          injectedContext: '',
          linkedSlices: [],
          memoryUpdated: false,
          archivedSessionsCount: 0,
          backgroundDistillSpawned: false,
          estimatedTokensInjected: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      const sliceBlocks = linkedSlices
        .map(
          (s) =>
            `<linked-project-slice project="${s.projectName}" sections="${s.sections.join(',')}" matched="${s.matchedTerms.join(',')}">\n${s.content}\n</linked-project-slice>`,
        )
        .join('\n\n');

      for (const s of linkedSlices) {
        session.injectedLinkedSlices.push(`${s.projectId}:${s.sections.join(',')}`);
      }
      saveSessionState(session);

      return {
        host: event.host,
        event: event.event,
        workspace,
        action: 'inject',
        readSuppressed: false,
        injectedContext: sliceBlocks,
        linkedSlices,
        memoryUpdated: false,
        archivedSessionsCount: 0,
        backgroundDistillSpawned: false,
        estimatedTokensInjected: estimateTokens(sliceBlocks),
        durationMs: Date.now() - startedAt,
      };
    }

    // 4. Stop / ManualSync: ALWAYS writes even when readSuppressed === true (/memoff)
    if (event.event === 'stop' || event.event === 'manual_sync') {
      const insights = extractTranscriptInsights(
        event.transcriptPath,
        session.userPrompts,
        session.editedFiles,
      );

      const deterministicPatch: MemoryPatch = {};
      if (insights.summaryLine) {
        deterministicPatch.sessionSummary = insights.summaryLine;
        deterministicPatch.touchedFiles = insights.mentionedFiles;
      }

      const synced = this.syncProject(
        workspace.rootPath,
        Object.keys(deterministicPatch).length > 0 ? deterministicPatch : undefined,
        { forceWrite: event.event === 'manual_sync' },
      );

      let backgroundDistillSpawned = false;
      if (config.distillMode === 'llm' && this.cliEntryPath) {
        backgroundDistillSpawned = spawnBackgroundDistiller({
          cliEntryPath: this.cliEntryPath,
          cwd: workspace.rootPath,
          transcriptPath: event.transcriptPath,
        });
      }

      // Track 2 Hybrid mode: optionally ask agent ONCE to submit a tiny JSON patch if substantial work occurred
      const totalPromptChars = session.userPrompts.reduce((acc, p) => acc + p.length, 0);
      const isSubstantial =
        session.editedFiles.length >= config.hybridMinEditedFiles &&
        totalPromptChars >= config.hybridMinPromptChars;
      const isNormalStop =
        !event.terminationReason || event.terminationReason === 'NO_TOOL_CALL';

      const shouldAskHybridCommit =
        event.event === 'stop' &&
        config.distillMode === 'hybrid' &&
        isSubstantial &&
        isNormalStop &&
        !event.continuationActive &&
        !session.committedInTurn &&
        session.stopPromptCount < 1;

      if (shouldAskHybridCommit) {
        session.stopPromptCount += 1;
        saveSessionState(session);
        return {
          host: event.host,
          event: event.event,
          workspace,
          action: 'continue_for_commit',
          readSuppressed: session.readSuppressed,
          injectedContext: '',
          linkedSlices: [],
          memoryUpdated: synced.updated,
          archivedSessionsCount: synced.archivedSessionsCount,
          backgroundDistillSpawned,
          estimatedTokensInjected: 0,
          continueReason:
            'Project_Memory: Substantial workspace edits detected. Call `memory_commit` once with a concise JSON patch (focus, key decisions/pitfalls, nextSteps, 1-line sessionSummary) — do NOT rewrite MEMORY.md directly — then finish.',
          durationMs: Date.now() - startedAt,
        };
      }

      saveSessionState(session);
      return {
        host: event.host,
        event: event.event,
        workspace,
        action: 'allow',
        readSuppressed: session.readSuppressed,
        injectedContext: '',
        linkedSlices: [],
        memoryUpdated: synced.updated,
        archivedSessionsCount: synced.archivedSessionsCount,
        backgroundDistillSpawned,
        estimatedTokensInjected: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      host: event.host,
      event: event.event,
      workspace,
      action: 'allow',
      readSuppressed: session.readSuppressed,
      injectedContext: '',
      linkedSlices: [],
      memoryUpdated: false,
      archivedSessionsCount: 0,
      backgroundDistillSpawned: false,
      estimatedTokensInjected: 0,
      durationMs: Date.now() - startedAt,
    };
  }
}
