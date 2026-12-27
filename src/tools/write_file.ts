import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, isAbsolute, dirname } from 'node:path';
import type { ToolDefinition } from '../types.ts';
import { atomicWrite, isBinary, hasBinaryExtension } from '../fsx.ts';
import { computeDiff, renderDiff } from '../diff.ts';

export const writeFileTool: ToolDefinition = {
  name: 'write_file',
  description:
    'Write content to a file at the specified path. Creates the file if it does not exist, or overwrites it if it does. For targeted changes to existing files, prefer edit_file instead.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path to the file to write (relative to cwd or absolute)',
      },
      content: {
        type: 'string',
        description: 'Content to write to the file',
      },
    },
    required: ['path', 'content'],
  },
  metadata: { readOnly: false, risk: 'low', source: 'builtin' },

  async execute(args: Record<string, unknown>, ctx): Promise<string> {
    const path = args.path as string;
    const content = args.content as string;

    if (!path) return 'Error: path is required';
    if (content === undefined) return 'Error: content is required';

    const fullPath = isAbsolute(path) ? path : join(process.cwd(), path);

    // Binary guard
    if (hasBinaryExtension(fullPath)) {
      return `Error: ${fullPath} appears to be a binary file`;
    }

    // Read existing content for diff preview and undo
    let existingContent = '';
    if (existsSync(fullPath)) {
      const buf = readFileSync(fullPath);
      if (isBinary(buf)) {
        return `Error: ${fullPath} appears to be a binary file`;
      }
      existingContent = buf.toString('utf-8');
    }

    // Push undo snapshot before modifying
    if (ctx.undo) {
      ctx.undo.pushIfExists(fullPath);
    }

    // Approval with diff preview (handled by agent.ts via needsApproval,
    // but we also provide the preview here for the approval request)
    if (ctx.requestApproval && ctx.runtimeState.approvalMode !== 'auto') {
      let preview: string;
      if (existingContent) {
        const diff = computeDiff(existingContent, content);
        preview = `Overwrite: ${fullPath}\n\n${renderDiff(diff)}`;
      } else {
        preview = `Create new file: ${fullPath}\n\n${content.slice(0, 500)}${content.length > 500 ? '...' : ''}`;
      }

      const approved = await ctx.requestApproval({
        tool: 'write_file',
        args: { path, content: content.slice(0, 200) },
        preview,
      });
      if (!approved) {
        return 'User declined to write file';
      }
    }

    // Create directory if needed
    const dir = dirname(fullPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    // Atomic write
    try {
      atomicWrite(fullPath, content);
      return `File written: ${fullPath} (${content.length} bytes)`;
    } catch (error) {
      return `Error writing file: ${(error as Error).message}`;
    }
  },
};