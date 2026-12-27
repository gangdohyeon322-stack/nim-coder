import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolDefinition } from '../types.ts';

export const listFilesTool: ToolDefinition = {
  name: 'list_files',
  description: 'List files and directories in the specified path',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Directory path to list (defaults to cwd)',
      },
    },
  },
  metadata: { readOnly: true, risk: 'none', source: 'builtin' },

  async execute(args: Record<string, unknown>): Promise<string> {
    const path = (args.path as string) || process.cwd();

    try {
      const stat = statSync(path);
      if (!stat.isDirectory()) {
        return `Error: ${path} is not a directory`;
      }

      const entries = readdirSync(path);
      const results: string[] = [];

      for (const entry of entries) {
        const fullPath = join(path, entry);
        const entryStat = statSync(fullPath);
        const type = entryStat.isDirectory() ? '[DIR]' : '[FILE]';
        const size = entryStat.isDirectory() ? '' : ` (${entryStat.size} bytes)`;
        results.push(`${type} ${entry}${size}`);
      }

      if (results.length === 0) {
        return `Directory is empty: ${path}`;
      }

      return results.join('\n');
    } catch (error) {
      return `Error listing directory: ${(error as Error).message}`;
    }
  },
};