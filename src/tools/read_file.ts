import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import type { ToolDefinition } from '../types.ts';

function isBinaryFile(path: string): boolean {
  try {
    const buffer = readFileSync(path);
    // Check for null bytes in first 8KB
    const sample = buffer.slice(0, 8192);
    return sample.includes(0);
  } catch {
    return false;
  }
}

export const readFileTool: ToolDefinition = {
  name: 'read_file',
  description: 'Read the contents of a file at the specified path',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path to the file to read (relative to cwd or absolute)',
      },
    },
    required: ['path'],
  },
  metadata: { readOnly: true, risk: 'none', source: 'builtin' },

  async execute(args: Record<string, unknown>): Promise<string> {
    const path = args.path as string;
    if (!path) {
      return 'Error: path is required';
    }

    const fullPath = isAbsolute(path) ? path : join(process.cwd(), path);

    if (!existsSync(fullPath)) {
      return `Error: File not found: ${fullPath}`;
    }

    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      return `Error: ${fullPath} is a directory, not a file`;
    }

    if (isBinaryFile(fullPath)) {
      return `Error: ${fullPath} appears to be a binary file`;
    }

    try {
      const content = readFileSync(fullPath, 'utf-8');
      return content;
    } catch (error) {
      return `Error reading file: ${(error as Error).message}`;
    }
  },
};