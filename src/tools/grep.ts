import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import type { ToolDefinition } from '../types.ts';

function isBinaryFile(path: string): boolean {
  try {
    const buffer = readFileSync(path);
    const sample = buffer.slice(0, 8192);
    return sample.includes(0);
  } catch {
    return false;
  }
}

export const grepTool: ToolDefinition = {
  name: 'grep',
  description: 'Search for a pattern in a file and return matching lines with line numbers',
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        description: 'Search pattern (regex)',
      },
      path: {
        type: 'string',
        description: 'File path to search in',
      },
    },
    required: ['pattern', 'path'],
  },
  metadata: { readOnly: true, risk: 'none', source: 'builtin' },

  async execute(args: Record<string, unknown>): Promise<string> {
    const pattern = args.pattern as string;
    const path = args.path as string;

    if (!pattern) {
      return 'Error: pattern is required';
    }
    if (!path) {
      return 'Error: path is required';
    }

    const fullPath = isAbsolute(path) ? path : join(process.cwd(), path);

    if (!existsSync(fullPath)) {
      return `Error: File not found: ${fullPath}`;
    }

    if (statSync(fullPath).isDirectory()) {
      return `Error: ${fullPath} is a directory, not a file`;
    }

    if (isBinaryFile(fullPath)) {
      return `Error: ${fullPath} appears to be a binary file`;
    }

    try {
      const content = readFileSync(fullPath, 'utf-8');
      const lines = content.split('\n');
      const regex = new RegExp(pattern, 'gi');
      const matches: string[] = [];

      for (let i = 0; i < lines.length; i++) {
        if (regex.test(lines[i])) {
          matches.push(`${i + 1}: ${lines[i]}`);
        }
        regex.lastIndex = 0; // Reset regex state
      }

      if (matches.length === 0) {
        return `No matches found for pattern: ${pattern}`;
      }

      return matches.join('\n');
    } catch (error) {
      return `Error searching file: ${(error as Error).message}`;
    }
  },
};