import readline from 'node:readline';
import {
  applyGitTrackMode,
  loadRegistry,
  loadSessionState,
  MemoryEngine,
  sanitizeMemoryPatch,
  saveConfigLayer,
  saveSessionState,
  type DistillMode,
  type GitTrackMode,
  type MemorySectionKey,
} from '@project-memory/core';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const VALID_SECTIONS = new Set<MemorySectionKey>([
  'focus',
  'map',
  'decisions',
  'next',
  'sessions',
  'links',
]);

export const MCP_TOOLS = [
  {
    name: 'memory_read',
    description:
      'Read the current workspace budgeted MEMORY.md wrapped in a conflict-safe authority envelope. Respects /memoff read suppression unless force=true.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Workspace directory (defaults to process cwd).' },
        sessionId: { type: 'string', description: 'Optional session ID to honor /memoff state.' },
        prompt: {
          type: 'string',
          description: 'Optional current user prompt for 0-token cross-project section slicing.',
        },
        budgetTokens: { type: 'number', description: 'Optional token budget override (default 1200).' },
        force: { type: 'boolean', description: 'Bypass /memoff suppression when explicitly requested.' },
      },
    },
  },
  {
    name: 'memory_commit',
    description:
      'Apply a compact incremental JSON patch to MEMORY.md (focus, decisions/pitfalls, nextSteps, 1-line sessionSummary) without rewriting the whole file. Refreshes project map, archives overflow, and updates global registry.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        sessionId: { type: 'string' },
        oneLiner: { type: 'string', description: 'Concise 1-line project summary.' },
        tags: { type: 'array', items: { type: 'string' } },
        focus: {
          type: 'object',
          properties: {
            goal: { type: 'string' },
            status: { type: 'string' },
            blockers: { type: 'array', items: { type: 'string' } },
          },
        },
        addDecisions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['text'],
            properties: {
              id: { type: 'string' },
              kind: { type: 'string', enum: ['decision', 'pitfall', 'constraint'] },
              text: { type: 'string' },
              supersedesId: { type: 'string' },
            },
          },
        },
        removeDecisionIds: { type: 'array', items: { type: 'string' } },
        nextSteps: { type: 'array', items: { type: 'string' } },
        addNextSteps: { type: 'array', items: { type: 'string' } },
        completeNextSteps: { type: 'array', items: { type: 'string' } },
        sessionSummary: { type: 'string', description: 'Single concise line summarizing this session.' },
        touchedFiles: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'memory_link',
    description:
      'Manage cross-project memory links and perform token-saving section-only fetches from linked projects without reading full external MEMORY.md files.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'add', 'remove', 'fetch_section'],
        },
        cwd: { type: 'string' },
        target: {
          type: 'string',
          description: 'Target project name, projectId, or absolute/relative directory path.',
        },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['focus', 'map', 'decisions', 'next', 'sessions', 'links'] },
          description: 'Sections to slice when action="fetch_section" (default ["focus","decisions"]).',
        },
        maxTokens: { type: 'number' },
      },
    },
  },
  {
    name: 'memory_control',
    description:
      'Control session read suppression (/memoff / /memon), switch git tracking mode (local-exclude vs tracked), configure distillMode, or inspect status.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'suppress_read', 'resume_read', 'set_git_mode', 'set_distill_mode'],
        },
        cwd: { type: 'string' },
        sessionId: { type: 'string' },
        gitMode: { type: 'string', enum: ['local-exclude', 'tracked'] },
        distillMode: { type: 'string', enum: ['deterministic', 'hybrid', 'llm'] },
        projectScope: { type: 'boolean' },
      },
    },
  },
];

export function handleMcpRequest(req: JsonRpcRequest, engine = new MemoryEngine()): Record<string, unknown> | null {
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'project-memory-mcp',
          version: '0.1.0',
        },
      },
    };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object'
      ? params.arguments
      : {}) as Record<string, unknown>;

    try {
      const payload = executeTool(name, args, engine);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
            },
          ],
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error executing ${name}: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${req.method}`,
    },
  };
}

function executeTool(name: string, args: Record<string, unknown>, engine: MemoryEngine): unknown {
  const cwd = typeof args.cwd === 'string' ? args.cwd : process.cwd();
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : `mcp:${cwd}`;

  if (name === 'memory_read') {
    const res = engine.readBudgetedMemory(cwd, {
      sessionId,
      budgetTokens: typeof args.budgetTokens === 'number' ? args.budgetTokens : undefined,
      promptForLinkRouting: typeof args.prompt === 'string' ? args.prompt : undefined,
      force: args.force === true,
    });
    if (res.readSuppressed) {
      return {
        readSuppressed: true,
        message: '/memoff is active for this session; memory read skipped (writes remain enabled).',
      };
    }
    return res.envelope;
  }

  if (name === 'memory_commit') {
    const patch = sanitizeMemoryPatch(args);
    const res = engine.commitPatch(cwd, patch, sessionId);
    return {
      ok: true,
      projectName: res.workspace.projectName,
      memoryPath: res.workspace.memoryPath,
      estimatedTokens: res.estimatedTokens,
      archivedSessionsCount: res.archivedSessionsCount,
    };
  }

  if (name === 'memory_link') {
    const action = typeof args.action === 'string' ? args.action : 'list';
    const target = typeof args.target === 'string' ? args.target : '';

    if (action === 'list') {
      const synced = engine.syncProject(cwd);
      const registry = loadRegistry();
      return {
        projectName: synced.workspace.projectName,
        linkedProjects: synced.doc.linkedProjects,
        registeredProjectsCount: Object.keys(registry.projects).length,
      };
    }

    if (action === 'add') {
      if (!target) throw new Error('target is required for action="add"');
      return engine.linkProject(cwd, target, true);
    }

    if (action === 'remove') {
      if (!target) throw new Error('target is required for action="remove"');
      return engine.unlinkProject(cwd, target, true);
    }

    if (action === 'fetch_section') {
      if (!target) throw new Error('target is required for action="fetch_section"');
      const rawSections = Array.isArray(args.sections) ? args.sections : ['focus', 'decisions'];
      const sections = rawSections.filter(
        (s): s is MemorySectionKey => typeof s === 'string' && VALID_SECTIONS.has(s as MemorySectionKey),
      );
      const slice = engine.fetchLinkedSection(
        cwd,
        target,
        sections.length > 0 ? sections : ['focus', 'decisions'],
        typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
      );
      if (!slice) {
        return { found: false, message: `Linked project not found in registry: ${target}` };
      }
      return slice.content;
    }

    throw new Error(`Unsupported memory_link action: ${action}`);
  }

  if (name === 'memory_control') {
    const action = typeof args.action === 'string' ? args.action : 'status';
    const { workspace, config } = engine.resolve(cwd);
    const state = loadSessionState(sessionId, workspace);

    if (action === 'status') {
      return {
        workspace,
        config: {
          gitTrackMode: config.gitTrackMode,
          distillMode: config.distillMode,
          budgetTokens: config.budgets.totalTokens,
        },
        session: {
          sessionId: state.sessionId,
          readSuppressed: state.readSuppressed,
          writeEnabled: state.writeEnabled,
          memoryInjected: state.memoryInjected,
        },
      };
    }

    if (action === 'suppress_read') {
      state.readSuppressed = true;
      state.writeEnabled = true;
      saveSessionState(state);
      return { ok: true, readSuppressed: true, writeEnabled: true };
    }

    if (action === 'resume_read') {
      state.readSuppressed = false;
      saveSessionState(state);
      return { ok: true, readSuppressed: false };
    }

    if (action === 'set_git_mode') {
      const gitMode = args.gitMode as GitTrackMode;
      if (gitMode !== 'local-exclude' && gitMode !== 'tracked') {
        throw new Error('gitMode must be "local-exclude" or "tracked"');
      }
      const configPath = saveConfigLayer(
        { gitTrackMode: gitMode },
        { rootPath: workspace.rootPath, projectScope: args.projectScope !== false },
      );
      const excludeRes = applyGitTrackMode(workspace, gitMode, config.memoryFileName);
      return { ok: true, gitMode, configPath, excludeUpdated: excludeRes.updated };
    }

    if (action === 'set_distill_mode') {
      const distillMode = args.distillMode as DistillMode;
      if (distillMode !== 'deterministic' && distillMode !== 'hybrid' && distillMode !== 'llm') {
        throw new Error('distillMode must be "deterministic", "hybrid", or "llm"');
      }
      const configPath = saveConfigLayer(
        { distillMode },
        { rootPath: workspace.rootPath, projectScope: args.projectScope === true },
      );
      return { ok: true, distillMode, configPath };
    }

    throw new Error(`Unsupported memory_control action: ${action}`);
  }

  throw new Error(`Unknown tool: ${name}`);
}

export function startMcpStdioServer(cliEntryPath?: string): void {
  const engine = new MemoryEngine({ cliEntryPath });
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = handleMcpRequest(req, engine);
      if (resp) {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      }
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: err instanceof Error ? err.message : 'Parse error',
          },
        })}\n`,
      );
    }
  });
}
