import type { MemoryEvent, MemoryOutcome } from '@project-memory/core';

export interface FormattedHookOutput {
  stdout: string;
  stderr?: string;
  exitCode: number;
}

export interface InstallOptions {
  cliEntryPath: string;
  skillsSourceDir: string;
  includeMcp?: boolean;
  targetDir?: string;
  /** Override `~/.t3/userdata/providers/antigravity` discovery root (mainly for tests/custom T3 installs). */
  t3ProvidersDir?: string;
  /** Automatically link Antigravity plugin into T3 Code isolated provider instances (default: true when targetDir is omitted). */
  linkT3Providers?: boolean;
}

export interface InstallResult {
  host: string;
  installedPaths: string[];
  notes: string[];
}

export interface HostAdapter {
  readonly name: string;
  normalizeEvent(eventArg: string, stdinRaw: string, extraArgs?: string[]): MemoryEvent;
  formatOutput(event: MemoryEvent, outcome: MemoryOutcome): FormattedHookOutput;
}

export function quotePosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}
