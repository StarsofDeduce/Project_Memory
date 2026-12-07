import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { handleMcpRequest } from './index.js';

let tempRoot = '';
let prevMemHome: string | undefined;

beforeEach(() => {
  prevMemHome = process.env.PROJECT_MEMORY_HOME;
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-mcp-test-'));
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

describe('@project-memory/mcp', () => {
  it('handles initialize, tools/list, commit, /memoff suppression, and cross-project fetch_section', () => {
    const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }) as {
      result: { serverInfo: { name: string } };
    };
    assert.equal(init.result.serverInfo.name, 'project-memory-mcp');

    const list = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['memory_read', 'memory_commit', 'memory_link', 'memory_control'],
    );

    const projA = path.join(tempRoot, 'mcp-proj-a');
    const projB = path.join(tempRoot, 'mcp-proj-b');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    // Commit to B
    handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'memory_commit',
        arguments: {
          cwd: projB,
          focus: { goal: 'API contract v2', status: 'stable' },
          addDecisions: [{ kind: 'constraint', text: 'Never break /v1/health response schema' }],
        },
      },
    });

    // Suppress read (/memoff) in session s1 on projA
    handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'memory_control',
        arguments: { action: 'suppress_read', cwd: projA, sessionId: 's1' },
      },
    });

    const suppressedRead = handleMcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'memory_read',
        arguments: { cwd: projA, sessionId: 's1' },
      },
    }) as { result: { content: Array<{ text: string }> } };
    assert.ok(suppressedRead.result.content[0]!.text.includes('readSuppressed'));

    // Link projA -> projB and fetch ONLY decisions section
    handleMcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'memory_link',
        arguments: { action: 'add', cwd: projA, target: projB },
      },
    });

    const sliced = handleMcpRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'memory_link',
        arguments: {
          action: 'fetch_section',
          cwd: projA,
          target: 'mcp-proj-b',
          sections: ['decisions'],
        },
      },
    }) as { result: { content: Array<{ text: string }> } };
    const sliceText = sliced.result.content[0]!.text;
    assert.ok(sliceText.includes('Never break /v1/health'));
    assert.ok(!sliceText.includes('## 1. Active Focus'));
  });
});
