import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  applyGitTrackMode,
  buildCompactProjectMap,
  createCriterionMemoryBridge,
  DEFAULT_CONFIG,
  estimateTokens,
  loadMemoryDocument,
  MemoryEngine,
  parseMemDirective,
  resolveWorkspace,
  saveConfigLayer,
} from './index.js';

let tempRoot = '';
let prevMemHome: string | undefined;

beforeEach(() => {
  prevMemHome = process.env.PROJECT_MEMORY_HOME;
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-core-test-'));
  process.env.PROJECT_MEMORY_HOME = path.join(tempRoot, 'mem-home');
});

afterEach(() => {
  if (prevMemHome === undefined) {
    delete process.env.PROJECT_MEMORY_HOME;
  } else {
    process.env.PROJECT_MEMORY_HOME = prevMemHome;
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('@project-memory/core', () => {
  it('resolves git repo, standalone directory, and unsafe generic directory to general inbox', () => {
    // 1. Git repo + .git/info/exclude
    const gitRepo = path.join(tempRoot, 'repo-alpha');
    fs.mkdirSync(gitRepo, { recursive: true });
    execFileSync('git', ['init'], { cwd: gitRepo, stdio: 'ignore' });

    const wsGit = resolveWorkspace(gitRepo, DEFAULT_CONFIG);
    assert.equal(wsGit.kind, 'git-repo');
    assert.equal(path.basename(wsGit.memoryPath), 'MEMORY.md');

    const excl = applyGitTrackMode(wsGit, 'local-exclude', 'MEMORY.md');
    assert.equal(excl.updated, true);
    assert.ok(excl.excludePath && fs.readFileSync(excl.excludePath, 'utf8').includes('MEMORY.md'));

    const tracked = applyGitTrackMode(wsGit, 'tracked', 'MEMORY.md');
    assert.equal(tracked.updated, true);
    assert.ok(tracked.excludePath && !fs.readFileSync(tracked.excludePath, 'utf8').includes('MEMORY.md'));

    // 2. Normal non-git directory -> local MEMORY.md
    const plainDir = path.join(tempRoot, 'plain-notes');
    fs.mkdirSync(plainDir, { recursive: true });
    const wsDir = resolveWorkspace(plainDir, DEFAULT_CONFIG);
    assert.equal(wsDir.kind, 'directory');
    assert.equal(wsDir.memoryPath, path.join(plainDir, 'MEMORY.md'));

    // 3. Unsafe generic directory ($HOME or undefined) -> general-inbox
    const wsHome = resolveWorkspace(os.homedir(), DEFAULT_CONFIG);
    assert.equal(wsHome.kind, 'general-inbox');
    assert.equal(wsHome.projectId, 'general-inbox');

    const wsUndefined = resolveWorkspace(undefined, DEFAULT_CONFIG);
    assert.equal(wsUndefined.kind, 'general-inbox');
  });

  it('builds compact project tree with ignore filtering, folding, and stable fingerprint', () => {
    const proj = path.join(tempRoot, 'tree-proj');
    fs.mkdirSync(path.join(proj, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'demo-app', devDependencies: { typescript: '5.8.0' } }));
    for (let i = 0; i < 12; i += 1) {
      fs.writeFileSync(path.join(proj, 'src', `file${i}.ts`), `export const x${i} = ${i};\n`);
    }

    const snap1 = buildCompactProjectMap(proj, DEFAULT_CONFIG);
    const snap2 = buildCompactProjectMap(proj, DEFAULT_CONFIG);

    assert.equal(snap1.fingerprint, snap2.fingerprint);
    assert.ok(!snap1.tree.includes('node_modules'));
    assert.ok(snap1.tree.includes('(+4 more)'));
    assert.ok(snap1.stackSummary.includes('TypeScript'));
  });

  it('enforces token budgets and archives overflow rolling sessions and decisions', () => {
    const proj = path.join(tempRoot, 'budget-proj');
    fs.mkdirSync(proj, { recursive: true });
    const engine = new MemoryEngine();

    for (let i = 1; i <= 7; i += 1) {
      engine.commitPatch(proj, {
        focus: { goal: `Milestone ${i}`, status: 'implementing' },
        addDecisions: [
          { kind: 'decision', text: `Architecture choice #${i}: keep payloads compact and deterministic.` },
          { kind: 'pitfall', text: `Pitfall #${i}: avoid circular hook invocation on stop.` },
        ],
        sessionSummary: `Completed task iteration ${i} with full verification`,
        touchedFiles: [`src/mod${i}.ts`],
      });
    }

    const { workspace } = engine.resolve(proj);
    const { doc } = loadMemoryDocument(workspace);

    assert.equal(doc.rollingSessions.length, DEFAULT_CONFIG.maxRollingSessions);
    assert.equal(doc.decisions.length, DEFAULT_CONFIG.maxDecisions);

    const archiveDir = path.join(process.env.PROJECT_MEMORY_HOME!, 'archives', workspace.projectId);
    assert.ok(fs.existsSync(archiveDir));
    const archiveFiles = fs.readdirSync(archiveDir);
    assert.ok(archiveFiles.length >= 1);
    const archiveContent = fs.readFileSync(path.join(archiveDir, archiveFiles[0]!), 'utf8');
    assert.ok(archiveContent.includes('Completed task iteration 1'));

    const read = engine.readBudgetedMemory(proj, { budgetTokens: 600 });
    assert.ok(estimateTokens(read.envelope) <= 760);
    assert.ok(read.envelope.includes('authority="workspace-ssot"'));
    assert.ok(read.envelope.includes('override-client-memory-for-project-facts'));
  });

  it('honors /memoff read suppression with zero leakage while still writing on Stop', () => {
    const proj = path.join(tempRoot, 'memoff-proj');
    fs.mkdirSync(proj, { recursive: true });
    const engine = new MemoryEngine();
    saveConfigLayer({ distillMode: 'deterministic' }, { rootPath: proj, projectScope: true });

    engine.commitPatch(proj, {
      focus: { goal: 'Secret existing goal', status: 'in-progress' },
    });

    // Directive parser precision check
    assert.equal(parseMemDirective('/memoff explain regex').directive, 'memoff');
    assert.equal(parseMemDirective('check path foo/memoff/bar').directive, undefined);

    // 1. First prompt with /memoff -> 0 tokens injected
    const offOutcome = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: proj,
      sessionId: 'sess-memoff',
      userPrompt: '/memoff write a quick sort helper',
    });
    assert.equal(offOutcome.action, 'allow');
    assert.equal(offOutcome.readSuppressed, true);
    assert.equal(offOutcome.injectedContext, '');
    assert.equal(offOutcome.estimatedTokensInjected, 0);

    // 2. Subsequent prompt in same session stays suppressed
    const turn2 = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: proj,
      sessionId: 'sess-memoff',
      userPrompt: 'add edge case tests for quick sort',
    });
    assert.equal(turn2.injectedContext, '');

    // 3. PostToolUse records edited file
    engine.handleEvent({
      host: 'antigravity',
      event: 'post_tool_use',
      cwd: proj,
      sessionId: 'sess-memoff',
      filePaths: [path.join(proj, 'sort.ts')],
    });

    // 4. Stop STILL writes memory even though readSuppressed === true
    const stopOutcome = engine.handleEvent({
      host: 'antigravity',
      event: 'stop',
      cwd: proj,
      sessionId: 'sess-memoff',
    });
    assert.equal(stopOutcome.memoryUpdated, true);
    const mdRaw = fs.readFileSync(path.join(proj, 'MEMORY.md'), 'utf8');
    assert.ok(mdRaw.includes('quick sort'));
    assert.ok(mdRaw.includes('sort.ts'));
  });

  it('injects budgeted memory once per normal session and routes cross-project slices on demand', () => {
    const parent = path.join(tempRoot, 'suite');
    const projA = path.join(parent, 'ServiceAlpha');
    const projB = path.join(parent, 'ProjectCriterion');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    const engine = new MemoryEngine();
    engine.commitPatch(projB, {
      oneLiner: 'Engineering standards engine with HostAdapter contract',
      focus: { goal: 'Ship Criterion v0.2', status: 'delivering' },
      addDecisions: [
        { kind: 'decision', text: 'All adapters must implement normalizeEvent and formatOutput cleanly.' },
      ],
      nextSteps: ['Publish npm package'],
      sessionSummary: 'Finished adapter contract',
    });
    engine.commitPatch(projA, {
      oneLiner: 'Alpha memory service',
      focus: { goal: 'Build alpha core', status: 'active' },
    });
    engine.linkProject(projA, projB, true);

    // Turn 1: unrelated prompt -> injects projA memory only, 0 linked slices
    const t1 = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: projA,
      sessionId: 'sess-normal',
      userPrompt: 'Fix unit tests in local module',
    });
    assert.equal(t1.action, 'inject');
    assert.equal(t1.linkedSlices.length, 0);
    assert.ok(t1.injectedContext.includes('ServiceAlpha'));
    assert.ok(!t1.injectedContext.includes('<linked-project-slice'));

    // Turn 2: unrelated prompt -> 0 tokens (no duplicate injection)
    const t2 = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: projA,
      sessionId: 'sess-normal',
      userPrompt: 'Refactor utils helper',
    });
    assert.equal(t2.action, 'allow');
    assert.equal(t2.injectedContext, '');

    // Turn 3: mentions ProjectCriterion + "contract/规范" -> 0-token slices ONLY matched section!
    const t3 = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: projA,
      sessionId: 'sess-normal',
      userPrompt: '请参考 ProjectCriterion 的规范契约对齐我们的接口',
    });
    assert.equal(t3.action, 'inject');
    assert.equal(t3.linkedSlices.length, 1);
    assert.equal(t3.linkedSlices[0]!.projectName, 'ProjectCriterion');
    assert.ok(t3.injectedContext.includes('normalizeEvent and formatOutput'));
    // Should NOT dump unrelated sections like rolling sessions
    assert.ok(!t3.injectedContext.includes('Finished adapter contract'));

    // Turn 4: same project+section already sliced in session -> deduplicated (0 tokens)
    const t4 = engine.handleEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: projA,
      sessionId: 'sess-normal',
      userPrompt: '再确认一下 ProjectCriterion 规范',
    });
    assert.equal(t4.action, 'allow');
    assert.equal(t4.injectedContext, '');
  });

  it('prevents Stop infinite loops via continuationActive guard and supports Criterion bridge', () => {
    const proj = path.join(tempRoot, 'bridge-proj');
    fs.mkdirSync(proj, { recursive: true });
    const bridge = createCriterionMemoryBridge();

    // First prompt
    const r1 = bridge.evaluateCriterionEvent({
      host: 'antigravity',
      event: 'user_prompt',
      cwd: proj,
      sessionId: 'sess-loop',
      userPrompt: 'Implement a comprehensive authentication subsystem with key rotation, audit logging, session revocation, and complete unit tests across all modules.',
    });
    assert.ok(r1 && r1.domain === 'memory');
    assert.equal(r1.action, 'nudge');

    // Simulate edited file
    bridge.evaluateCriterionEvent({
      host: 'antigravity',
      event: 'post_tool_use',
      cwd: proj,
      sessionId: 'sess-loop',
      filePaths: [path.join(proj, 'auth.ts')],
    });

    // First Stop (hybrid mode, continuationActive=false) -> asks ONCE to commit patch
    const stop1 = bridge.evaluateCriterionEvent({
      host: 'antigravity',
      event: 'stop',
      cwd: proj,
      sessionId: 'sess-loop',
      continuationActive: false,
    });
    assert.ok(stop1 && stop1.action === 'continue');

    // Second Stop (continuationActive=true) -> MUST allow to prevent infinite loop
    const stop2 = bridge.evaluateCriterionEvent({
      host: 'antigravity',
      event: 'stop',
      cwd: proj,
      sessionId: 'sess-loop',
      continuationActive: true,
    });
    assert.ok(stop2 && stop2.action === 'allow');
  });
});
