export type HostKind =
  | 'antigravity'
  | 'claude-code'
  | 'codex'
  | 'mcp'
  | 'cli'
  | 'chatgpt'
  | 'gemini-web'
  | 'generic';

export type MemoryEventKind =
  | 'session_start'
  | 'user_prompt'
  | 'post_tool_use'
  | 'stop'
  | 'manual_sync';

export type DistillMode = 'deterministic' | 'hybrid' | 'llm';

export type GitTrackMode = 'local-exclude' | 'tracked';

export type WorkspaceKind = 'git-repo' | 'directory' | 'general-inbox';

export type MemorySectionKey =
  | 'focus'
  | 'map'
  | 'decisions'
  | 'next'
  | 'sessions'
  | 'links';

export interface LlmDistillerConfig {
  enabled: boolean;
  provider: 'openai-compatible' | 'ollama';
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  timeoutMs: number;
  maxInputChars: number;
}

export interface TokenBudgetConfig {
  totalTokens: number;
  focusTokens: number;
  mapTokens: number;
  decisionsTokens: number;
  nextTokens: number;
  sessionsTokens: number;
  linksTokens: number;
  linkedSliceTokens: number;
}

export interface MemoryConfig {
  version: number;
  memoryFileName: string;
  gitTrackMode: GitTrackMode;
  distillMode: DistillMode;
  maxDecisions: number;
  maxNextSteps: number;
  maxRollingSessions: number;
  treeMaxDepth: number;
  treeMaxEntriesPerDir: number;
  treeIgnorePatterns: string[];
  autoDiscoverSiblingLinks: boolean;
  autoInjectLinkedSlices: boolean;
  maxLinkedSlicesPerTurn: number;
  hybridMinEditedFiles: number;
  hybridMinPromptChars: number;
  maxHookDepth: number;
  conflictGuardEnabled: boolean;
  budgets: TokenBudgetConfig;
  llm: LlmDistillerConfig;
}

export type PartialMemoryConfig = {
  version?: number;
  memoryFileName?: string;
  gitTrackMode?: GitTrackMode;
  distillMode?: DistillMode;
  maxDecisions?: number;
  maxNextSteps?: number;
  maxRollingSessions?: number;
  treeMaxDepth?: number;
  treeMaxEntriesPerDir?: number;
  treeIgnorePatterns?: string[];
  autoDiscoverSiblingLinks?: boolean;
  autoInjectLinkedSlices?: boolean;
  maxLinkedSlicesPerTurn?: number;
  hybridMinEditedFiles?: number;
  hybridMinPromptChars?: number;
  maxHookDepth?: number;
  conflictGuardEnabled?: boolean;
  budgets?: Partial<TokenBudgetConfig>;
  llm?: Partial<LlmDistillerConfig>;
};

export interface ResolvedWorkspace {
  projectId: string;
  projectName: string;
  kind: WorkspaceKind;
  rootPath: string;
  memoryPath: string;
  isGitRepo: boolean;
  gitBranch: string | null;
  gitRemoteUrl: string | null;
}

export interface DecisionItem {
  id: string;
  kind: 'decision' | 'pitfall' | 'constraint';
  text: string;
  updatedAt: string;
}

export interface SessionLogEntry {
  date: string;
  summary: string;
  files: string[];
}

export interface LinkedProjectRef {
  projectId: string;
  name: string;
  memoryPath: string;
  oneLiner: string;
  relation: 'manual' | 'sibling' | 'dependency';
  keywords: string[];
}

export interface MemoryDocument {
  projectId: string;
  projectName: string;
  workspaceKind: WorkspaceKind;
  rootPath: string;
  updatedAt: string;
  gitBranch: string;
  tags: string[];
  oneLiner: string;
  focus: {
    goal: string;
    status: string;
    blockers: string[];
  };
  projectMap: {
    fingerprint: string;
    tree: string;
    stackSummary: string;
  };
  decisions: DecisionItem[];
  nextSteps: string[];
  rollingSessions: SessionLogEntry[];
  linkedProjects: LinkedProjectRef[];
}

export interface MemoryPatch {
  oneLiner?: string;
  tags?: string[];
  focus?: {
    goal?: string;
    status?: string;
    blockers?: string[];
  };
  addDecisions?: Array<{
    id?: string;
    kind?: 'decision' | 'pitfall' | 'constraint';
    text: string;
    supersedesId?: string;
  }>;
  removeDecisionIds?: string[];
  nextSteps?: string[];
  addNextSteps?: string[];
  completeNextSteps?: string[];
  sessionSummary?: string;
  touchedFiles?: string[];
}

export interface RegistryEntry {
  projectId: string;
  name: string;
  workspaceKind: WorkspaceKind;
  rootPath: string;
  memoryPath: string;
  oneLiner: string;
  keywords: string[];
  tags: string[];
  availableSections: MemorySectionKey[];
  updatedAt: string;
}

export interface ProjectRegistry {
  version: number;
  updatedAt: string;
  projects: Record<string, RegistryEntry>;
  manualLinks: Record<string, string[]>;
}

export interface MemoryEvent {
  host: HostKind;
  event: MemoryEventKind;
  cwd?: string;
  sessionId: string;
  userPrompt?: string;
  transcriptPath?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  filePaths?: string[];
  command?: string;
  continuationActive?: boolean;
  terminationReason?: string;
  raw?: unknown;
}

export interface SessionMemoryState {
  sessionId: string;
  projectId: string;
  memoryPath: string;
  createdAt: number;
  updatedAt: number;
  readSuppressed: boolean;
  writeEnabled: boolean;
  memoryInjected: boolean;
  injectedLinkedSlices: string[];
  editedFiles: string[];
  commandsRun: string[];
  userPrompts: string[];
  committedInTurn: boolean;
  stopPromptCount: number;
}

export interface LinkedSlice {
  projectId: string;
  projectName: string;
  memoryPath: string;
  matchedTerms: string[];
  sections: MemorySectionKey[];
  content: string;
  estimatedTokens: number;
}

export interface MemoryOutcome {
  host: HostKind;
  event: MemoryEventKind;
  workspace: ResolvedWorkspace;
  action: 'allow' | 'inject' | 'continue_for_commit';
  readSuppressed: boolean;
  memCommand?: 'memoff' | 'memon';
  injectedContext: string;
  userNotice?: string;
  linkedSlices: LinkedSlice[];
  memoryUpdated: boolean;
  archivedSessionsCount: number;
  backgroundDistillSpawned: boolean;
  estimatedTokensInjected: number;
  continueReason?: string;
  durationMs: number;
}

export interface TranscriptInsights {
  userMessages: string[];
  lastAssistantSnippet: string;
  mentionedFiles: string[];
  summaryLine: string;
}
