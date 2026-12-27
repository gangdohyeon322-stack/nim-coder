import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { InternalMessage } from './types.ts';

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '__pycache__', '.venv', 'venv']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', '*.log', '*.tmp']);

export interface ContextOptions {
  cwd: string;
  maxDepth?: number;
  maxFiles?: number;
}

export function buildFileTree(options: ContextOptions): string {
  const { cwd, maxDepth = 3, maxFiles = 100 } = options;
  const lines: string[] = [];
  let fileCount = 0;

  function walk(dir: string, prefix: string, depth: number) {
    if (depth > maxDepth || fileCount >= maxFiles) return;

    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    // Filter ignored entries
    entries = entries.filter((e) => {
      if (IGNORED_DIRS.has(e)) return false;
      for (const pattern of IGNORED_FILES) {
        if (e.endsWith(pattern.replace('*', ''))) return false;
      }
      return true;
    });

    entries.sort((a, b) => {
      const aIsDir = statSync(join(dir, a)).isDirectory();
      const bIsDir = statSync(join(dir, b)).isDirectory();
      if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
      return a.localeCompare(b);
    });

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const fullPath = join(dir, entry);
      const isDir = statSync(fullPath).isDirectory();
      const isLast = i === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';

      lines.push(`${prefix}${connector}${entry}${isDir ? '/' : ''}`);
      fileCount++;

      if (isDir && depth < maxDepth) {
        walk(fullPath, prefix + (isLast ? '    ' : '│   '), depth + 1);
      }
    }
  }

  lines.push(relative(process.cwd(), cwd) || '.');
  walk(cwd, '', 1);

  if (fileCount >= maxFiles) {
    lines.push(`... (truncated at ${maxFiles} files)`);
  }

  return lines.join('\n');
}

export function expandAtReferences(input: string, cwd: string): { text: string; attachments: InternalMessage[] } {
  const atRegex = /@([^\s@]+)/g;
  const attachments: InternalMessage[] = [];
  let match;

  while ((match = atRegex.exec(input)) !== null) {
    const path = match[1];
    const fullPath = join(cwd, path);

    if (existsSync(fullPath) && statSync(fullPath).isFile()) {
      try {
        const content = readFileSync(fullPath, 'utf-8');
        attachments.push({
          role: 'user',
          content: `Attached file: ${path}\n\n${content}`,
        });
      } catch {
        // Skip if can't read
      }
    }
  }

  return { text: input, attachments };
}

export function estimateTokens(text: string): number {
  // Rough estimate: ~4 characters per token
  return Math.ceil(text.length / 4);
}