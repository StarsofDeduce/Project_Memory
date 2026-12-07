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
