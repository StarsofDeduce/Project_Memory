import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { MemoryEngine } from '@project-memory/core';
import {
  antigravityAdapter,
  buildWebClientBundle,
  claudeCodeAdapter,
  codexAdapter,
  installAntigravity,
  installClaudeCode,
  installCodex,
  uninstallAntigravity,
  uninstallClaudeCode,
  uninstallCodex,
} from './index.js';

let tempRoot = '';
let prevMemHome: string | undefined;

beforeEach(() => {
  prevMemHome = process.env.PROJECT_MEMORY_HOME;
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-adapters-test-'));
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

describe('@project-memory/adapters', () => {
  it('converts Antigravity PreInvocation (/memoff & normal) and Stop payloads accurately', () => {
    const proj = path.join(tempRoot, 'agy-proj');
    fs.mkdirSync(proj, { recursive: true });
    const engine = new MemoryEngine();
    engine.commitPatch(proj, { focus: { goal: 'Build adapters', status: 'testing' } });

    // /memoff -> empty systemMessage (0 model tokens) + user_markdown notice
    const offEvt = antigravityAdapter.normalizeEvent(
      'pre-invocation',
      JSON.stringify({
        conversationId: 'agy-1',
        cwd: proj,
        hookEventName: 'PreInvocation',
        lastUserInput: '/memoff say hi',
      }),
    );
    const offOut = antigravityAdapter.formatOutput(offEvt, engine.handleEvent(offEvt));
    const offJson = JSON.parse(offOut.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string; metadata?: { user_markdown?: string } } }>;
    };
    assert.equal(offJson.injectSteps[0]?.systemMessage.systemMessage, '');
    assert.ok(offJson.injectSteps[0]?.systemMessage.metadata?.user_markdown?.includes('/memoff'));

    // Normal -> injects <project-memory>
    const onEvt = antigravityAdapter.normalizeEvent(
      'pre-invocation',
      JSON.stringify({
        conversationId: 'agy-2',
        cwd: proj,
        hookEventName: 'PreInvocation',
        lastUserInput: 'continue work',
      }),
    );
    const onOut = antigravityAdapter.formatOutput(onEvt, engine.handleEvent(onEvt));
    assert.ok(onOut.stdout.includes('authority=\\"workspace-ssot\\"'));
    assert.ok(onOut.stdout.includes('Build adapters'));
  });

  it('converts Claude Code UserPromptSubmit and installs/uninstalls losslessly without clobbering user hooks', () => {
    const claudeDir = path.join(tempRoot, '.claude');
    const skillsSrc = path.join(tempRoot, 'skills-src');
    fs.mkdirSync(path.join(skillsSrc, 'memory-distill'), { recursive: true });
    fs.writeFileSync(path.join(skillsSrc, 'memory-distill', 'SKILL.md'), '# test');
    fs.mkdirSync(claudeDir, { recursive: true });

    // Pre-existing user hook (e.g. Project_Criterion)
    const settingsPath = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'node criterion.js hook claude-code stop' }] }],
        },
      }),
    );

    // Install twice (idempotency check)
    installClaudeCode({ cliEntryPath: '/fake/Project_Memory/bin.js', skillsSourceDir: skillsSrc, targetDir: claudeDir });
    installClaudeCode({ cliEntryPath: '/fake/Project_Memory/bin.js', skillsSourceDir: skillsSrc, targetDir: claudeDir });

    const afterInstall = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    // Must preserve Criterion hook + add exactly ONE Project_Memory hook on Stop
    assert.equal(afterInstall.hooks.Stop?.length, 2);
    assert.equal(afterInstall.hooks.UserPromptSubmit?.length, 1);

    // Uninstall removes only Project_Memory hooks, keeps Criterion hook intact
    const un = uninstallClaudeCode(claudeDir);
    assert.equal(un.removed, true);
    const afterUninstall = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    assert.equal(afterUninstall.hooks.Stop?.length, 1);
    assert.equal(afterUninstall.hooks.UserPromptSubmit, undefined);

    // Protocol test for UserPromptSubmit
    const proj = path.join(tempRoot, 'cc-proj');
    fs.mkdirSync(proj, { recursive: true });
    const engine = new MemoryEngine();
    const evt = claudeCodeAdapter.normalizeEvent(
      'user-prompt-submit',
      JSON.stringify({ session_id: 'cc-1', cwd: proj, prompt: 'hello' }),
    );
    const out = claudeCodeAdapter.formatOutput(evt, engine.handleEvent(evt));
    const parsed = JSON.parse(out.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    assert.equal(parsed.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.ok(parsed.hookSpecificOutput.additionalContext.includes('<project-memory'));
  });

  it('installs and cleanly uninstalls Antigravity plugin and builds ChatGPT conflict-safe bundle', () => {
    const agyPluginDir = path.join(tempRoot, 'agy-plugin');
    const skillsSrc = path.join(tempRoot, 'skills-src-2');
    fs.mkdirSync(path.join(skillsSrc, 'memory-cross-project'), { recursive: true });
    fs.writeFileSync(path.join(skillsSrc, 'memory-cross-project', 'SKILL.md'), '# cross');

    const res = installAntigravity({
      cliEntryPath: '/fake/Project_Memory/bin.js',
      skillsSourceDir: skillsSrc,
      targetDir: agyPluginDir,
    });
    assert.ok(res.installedPaths.length >= 4);
    assert.ok(fs.existsSync(path.join(agyPluginDir, 'hooks.json')));
    assert.ok(fs.existsSync(path.join(agyPluginDir, 'mcp_config.json')));

    const un = uninstallAntigravity(agyPluginDir);
    assert.equal(un.removed, true);
    assert.equal(fs.existsSync(agyPluginDir), false);

    // ChatGPT export + ingest round-trip
    const proj = path.join(tempRoot, 'web-proj');
    fs.mkdirSync(proj, { recursive: true });
    const bundle = buildWebClientBundle({ cwd: proj, client: 'chatgpt', lang: 'zh' });
    assert.ok(bundle.fullBundle.includes('ChatGPT'));
    assert.ok(bundle.fullBundle.includes('authority="workspace-ssot"'));
    assert.ok(bundle.fullBundle.includes('MEMORY_PATCH'));

    const engine = new MemoryEngine();
    const ingested = engine.ingestFromText(
      proj,
      `Great chat!\n<!-- MEMORY_PATCH\n{"focus":{"goal":"Ship web bridge","status":"done"},"sessionSummary":"Synced from ChatGPT"}\nMEMORY_PATCH -->`,
    );
    assert.equal(ingested.applied, true);
    const md = fs.readFileSync(path.join(proj, 'MEMORY.md'), 'utf8');
    assert.ok(md.includes('Ship web bridge'));
    assert.ok(md.includes('Synced from ChatGPT'));
  });

  it('auto-links Antigravity plugin into T3 Code isolated provider instances and cleans up on uninstall', () => {
    const agyPluginDir = path.join(tempRoot, 'agy-main-plugin');
    const skillsSrc = path.join(tempRoot, 'skills-src-t3');
    fs.mkdirSync(path.join(skillsSrc, 'memory-distill'), { recursive: true });
    fs.writeFileSync(path.join(skillsSrc, 'memory-distill', 'SKILL.md'), '# distill');

    const t3Root = path.join(tempRoot, 't3-providers-agy');
    const instA = path.join(t3Root, 'aaa111');
    const instB = path.join(t3Root, 'bbb222');
    fs.mkdirSync(path.join(instA, 'config', 'plugins'), { recursive: true });
    fs.mkdirSync(path.join(instB, 'config', 'plugins'), { recursive: true });

    // Install twice to verify idempotency
    const res1 = installAntigravity({
      cliEntryPath: '/fake/Project_Memory/bin.js',
      skillsSourceDir: skillsSrc,
      targetDir: agyPluginDir,
      t3ProvidersDir: t3Root,
    });
    const res2 = installAntigravity({
      cliEntryPath: '/fake/Project_Memory/bin.js',
      skillsSourceDir: skillsSrc,
      targetDir: agyPluginDir,
      t3ProvidersDir: t3Root,
    });
    assert.ok(res1.notes.some((n) => n.includes('2 T3 Code')));
    assert.ok(res2.notes.some((n) => n.includes('2 T3 Code')));

    const linkA = path.join(instA, 'config', 'plugins', 'project-memory');
    const linkB = path.join(instB, 'config', 'plugins', 'project-memory');
    assert.ok(fs.existsSync(path.join(linkA, 'hooks.json')));
    assert.ok(fs.existsSync(path.join(linkB, 'plugin.json')));

    const un = uninstallAntigravity(agyPluginDir, { t3ProvidersDir: t3Root });
    assert.equal(un.removed, true);
    assert.equal(un.unlinkedT3Paths.length, 2);
    assert.equal(fs.existsSync(linkA), false);
    assert.equal(fs.existsSync(linkB), false);
  });

  it('converts Codex hooks and installs/uninstalls hooks.json losslessly', () => {
    const codexDir = path.join(tempRoot, '.codex');
    const skillsSrc = path.join(tempRoot, 'skills-src-codex');
    fs.mkdirSync(path.join(skillsSrc, 'memory-distill'), { recursive: true });
    fs.writeFileSync(path.join(skillsSrc, 'memory-distill', 'SKILL.md'), '# codex');
    fs.mkdirSync(codexDir, { recursive: true });

    const hooksPath = path.join(codexDir, 'hooks.json');
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'orca-codex-hook.cmd', timeout: 10 }] }],
          Stop: [{ hooks: [{ type: 'command', command: 'orca-codex-hook.cmd', timeout: 10 }] }],
        },
      }),
    );

    // Install twice (idempotent)
    installCodex({ cliEntryPath: '/fake/Project_Memory/bin.js', skillsSourceDir: skillsSrc, targetDir: codexDir });
    installCodex({ cliEntryPath: '/fake/Project_Memory/bin.js', skillsSourceDir: skillsSrc, targetDir: codexDir });

    const afterInstall = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    assert.equal(afterInstall.hooks.UserPromptSubmit?.length, 2);
    assert.equal(afterInstall.hooks.PostToolUse?.length, 1);
    assert.equal(afterInstall.hooks.Stop?.length, 2);

    // Uninstall preserves pre-existing hooks
    const un = uninstallCodex(codexDir);
    assert.equal(un.removed, true);
    const afterUninstall = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    assert.equal(afterUninstall.hooks.UserPromptSubmit?.length, 1);
    assert.equal(afterUninstall.hooks.PostToolUse, undefined);
    assert.equal(afterUninstall.hooks.Stop?.length, 1);

    // Protocol verification: normal inject + /memoff suppression
    const proj = path.join(tempRoot, 'codex-proj');
    fs.mkdirSync(proj, { recursive: true });
    const engine = new MemoryEngine();

    const offEvt = codexAdapter.normalizeEvent(
      'user-prompt-submit',
      JSON.stringify({ session_id: 'cx-off', cwd: proj, prompt: '/memoff quick question' }),
    );
    const offOut = codexAdapter.formatOutput(offEvt, engine.handleEvent(offEvt));
    assert.equal(offOut.stdout, '{}');

    const onEvt = codexAdapter.normalizeEvent(
      'user-prompt-submit',
      JSON.stringify({ session_id: 'cx-on', cwd: proj, prompt: 'continue feature' }),
    );
    const onOut = codexAdapter.formatOutput(onEvt, engine.handleEvent(onEvt));
    const parsed = JSON.parse(onOut.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    assert.equal(parsed.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.ok(parsed.hookSpecificOutput.additionalContext.includes('<project-memory'));
  });
});
