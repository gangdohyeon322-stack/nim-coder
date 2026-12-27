// edit_file tool: partial file edit with string replacement and newline normalization.

import { existsSync, readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import type { ToolDefinition } from '../types.ts';
import { normalizeNewlines, detectLineEnding, atomicWritePreservingNewlines, isBinary, hasBinaryExtension } from '../fsx.ts';

export const editFileTool: ToolDefinition = {
  name: 'edit_file',
  description:
    'Edit a file by replacing a specific string with new content. Use this for targeted changes instead of rewriting the whole file. The old_string must match exactly (including whitespace) one location in the file.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path to the file to edit (relative to cwd or absolute)',
      },
      old_string: {
        type: 'string',
        description: 'The exact text to find and replace (must be unique in the file)',
      },
      new_string: {
        type: 'string',
        description: 'The text to replace it with',
      },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  metadata: { readOnly: false, risk: 'low', source: 'builtin' },

  async execute(args: Record<string, unknown>, ctx): Promise<string> {
    const path = args.path as string;
    const oldString = args.old_string as string;
    const newString = args.new_string as string;

    if (!path) return 'Error: path is required';
    if (oldString === undefined) return 'Error: old_string is required';
    if (newString === undefined) return 'Error: new_string is required';

    const fullPath = isAbsolute(path) ? path : join(process.cwd(), path);

    if (!existsSync(fullPath)) {
      return `Error: File not found: ${fullPath}`;
    }

    // Binary guard
    if (hasBinaryExtension(fullPath)) {
      return `Error: ${fullPath} appears to be a binary file`;
    }

    const rawContent = readFileSync(fullPath, 'utf-8');
    if (isBinary(Buffer.from(rawContent))) {
      return `Error: ${fullPath} appears to be a binary file`;
    }

    const lineEnding = detectLineEnding(rawContent);

    // Normalize both the file content and the search string for matching
    const normalizedContent = normalizeNewlines(rawContent);
    const normalizedOld = normalizeNewlines(oldString);

    // Find the match — must be unique
    const firstIndex = normalizedContent.indexOf(normalizedOld);
    if (firstIndex === -1) {
      return `Error: old_string not found in ${fullPath}. Make sure it matches exactly (including whitespace and indentation).`;
    }

    const secondIndex = normalizedContent.indexOf(normalizedOld, firstIndex + 1);
    if (secondIndex !== -1) {
      return `Error: old_string matches multiple locations in ${fullPath}. Provide more context to make it unique.`;
    }

    // Perform the replacement
    const normalizedNew = normalizeNewlines(newString);
    const updatedContent =
      normalizedContent.slice(0, firstIndex) +
      normalizedNew +
      normalizedContent.slice(firstIndex + normalizedOld.length);

    // Request approval for write operations
    const needsApproval = ctx.runtimeState.approvalMode !== 'auto';
    if (needsApproval && ctx.requestApproval) {
      // Build a preview diff
      const { computeDiff, renderDiff } = await import('../diff.ts');
      const diff = computeDiff(rawContent, updatedContent);
      const diffPreview = renderDiff(diff);

      const approved = await ctx.requestApproval({
        tool: 'edit_file',
        args: { path, old_string: oldString.slice(0, 200), new_string: newString.slice(0, 200) },
        preview: `Edit: ${fullPath}\n\n${diffPreview}`,
      });

      if (!approved) {
        return 'User declined to edit file';
      }
    }

    // Push undo snapshot before modifying
    if (ctx.undo) {
      ctx.undo.push(fullPath, rawContent);
    }

    // Atomic write preserving original line endings
    atomicWritePreservingNewlines(fullPath, updatedContent, lineEnding);

    return `Edited: ${fullPath} (${oldString.length} → ${newString.length} chars)`;
  },
};