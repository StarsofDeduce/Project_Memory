import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BIN_PATH = path.join(__dirname, 'bin.js');

let tempRoot = '';
let memHome = '';

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-cli-e2e-'));
  memHome = path.join(tempRoot, 'mem-home');
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function runMem(args: string[], options?: { cwd?: string; input?: string }): string {
  return execFileSync(process.execPath, [BIN_PATH, ...args], {
    cwd: options?.cwd ?? tempRoot,
    input: options?.input,
    encoding: 'utf8',
    env: {
      ...process.env,
      PROJECT_MEMORY_HOME: memHome,
      PROJECT_MEMORY_DISTILL_MODE: 'deterministic',
    },
  });
}

describe('@project-memory/cli E2E', () => {
  it('runs complete CLI lifecycle: init -> /memoff hook -> stop write -> link -> fetch-link -> export/ingest', () => {
    const projA = path.join(tempRoot, 'AlphaApp');
    const projB = path.join(tempRoot, 'BetaLib');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    // 1. Init both projects
    const initA = JSON.parse(runMem(['init', '--cwd', projA])) as { ok: boolean; memoryPath: string };
    assert.equal(initA.ok, true);
    assert.ok(fs.existsSync(initA.memoryPath));

    runMem([
      'commit',
      '--cwd',
      projB,
      '--json',
      JSON.stringify({
        oneLiner: 'Shared crypto helpers',
        addDecisions: [{ kind: 'decision', text: 'Use Ed25519 signatures exclusively' }],
      }),
    ]);

    // 2. Link AlphaApp <-> BetaLib and fetch targeted section
    runMem(['link', projB, '--cwd', projA]);
    const fetched = runMem(['fetch-link', 'BetaLib', '--sections', 'decisions', '--cwd', projA]);
    assert.ok(fetched.includes('Ed25519'));

    // 3. Antigravity PreInvocation with /memoff -> 0 memory injected
    const hookOff = runMem(['hook', 'antigravity', 'pre-invocation'], {
      input: JSON.stringify({
        conversationId: 'e2e-1',
        cwd: projA,
        hookEventName: 'PreInvocation',
        lastUserInput: '/memoff brainstorm a CLI flag name',
      }),
    });
    assert.ok(!hookOff.includes('<project-memory'));

    // 4. Antigravity Stop -> still writes session summary to AlphaApp/MEMORY.md
    runMem(['hook', 'antigravity', 'stop'], {
      input: JSON.stringify({
        conversationId: 'e2e-1',
        cwd: projA,
        hookEventName: 'Stop',
      }),
    });
    const alphaMd = fs.readFileSync(path.join(projA, 'MEMORY.md'), 'utf8');
    assert.ok(alphaMd.includes('brainstorm a CLI flag name'));

    // 5. Export for ChatGPT + ingest MEMORY_PATCH
    const exported = runMem(['export', '--client', 'chatgpt', '--cwd', projA]);
    assert.ok(exported.includes('authority="workspace-ssot"'));
    assert.ok(exported.includes('ChatGPT'));

    const ingestOut = JSON.parse(
      runMem(['ingest', '--cwd', projA], {
        input: '<!-- MEMORY_PATCH {"focus":{"goal":"Release v1.0","status":"ready"}} MEMORY_PATCH -->',
      }),
    ) as { ok: boolean };
    assert.equal(ingestOut.ok, true);
    assert.ok(fs.readFileSync(path.join(projA, 'MEMORY.md'), 'utf8').includes('Release v1.0'));
  });
});
