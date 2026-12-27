import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Language, NimCoderConfig } from './config.ts';

export function buildSystemPrompt(config: NimCoderConfig, cwd: string): string {
  // If config.systemPrompt is set, use it directly
  if (config.systemPrompt) {
    return config.systemPrompt;
  }

  const parts: string[] = [];

  // Core identity
  parts.push(`You are nim-coder, a terminal coding assistant.

## Tool Usage Rules
- Use tools when they help answer the user's question or complete a task.
- Always read a file before editing it.
- When creating files, prefer creating new files over editing existing ones unless asked to modify.
- Use run_command for git operations and shell tasks.
- Be concise but thorough. Explain what you're doing when using tools.`);

  // Language rule
  const lang = config.language ?? 'auto';
  if (lang === 'auto') {
    parts.push('Always respond to the user in the same language they use.');
  } else if (lang === 'en') {
    parts.push('Always respond to the user in English.');
  } else if (lang === 'ko') {
    parts.push('Always respond to the user in Korean.');
  }

  // Project instructions (NIM.md or CLAUDE.md)
  const nimPath = join(cwd, 'NIM.md');
  const claudePath = join(cwd, 'CLAUDE.md');
  if (existsSync(nimPath)) {
    const content = readFileSync(nimPath, 'utf-8');
    parts.push(`\n## Project Instructions (NIM.md)\n${content}`);
  } else if (existsSync(claudePath)) {
    const content = readFileSync(claudePath, 'utf-8');
    parts.push(`\n## Project Instructions (CLAUDE.md)\n${content}`);
  }

  return parts.join('\n\n');
}

export function getRoleInstructions(role: string): string {
  switch (role) {
    case 'explore':
      return 'You are an exploration agent. Read files, list directories, and gather information. Do not modify anything.';
    case 'coder':
      return 'You are a coding agent. You can read and write files, run commands. Focus on implementing the requested changes.';
    case 'reviewer':
      return 'You are a code review agent. Analyze code for bugs, style issues, and improvements. Provide detailed feedback.';
    default:
      return '';
  }
}