import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import type { InternalMessage, ImageBlock } from './types.ts';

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

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const IMAGE_MEDIA_TYPES: Record<string, ImageBlock['mediaType']> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

/**
 * Detect if a model supports vision (image input).
 * Uses model name heuristics + optional config override.
 */
export function supportsVision(model: string, configOverride?: boolean): boolean {
  if (configOverride !== undefined) return configOverride;

  const lower = model.toLowerCase();
  // Claude models with vision support
  if (lower.includes('claude') && (lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku'))) return true;
  // GPT-4o and later
  if (lower.includes('gpt-4o') || lower.includes('gpt-4-vision')) return true;
  // Gemini
  if (lower.includes('gemini')) return true;
  // Most NIM models don't support vision
  if (lower.includes('nim/') || lower.includes('llama') || lower.includes('mixtral')) return false;

  return false; // Default: no vision
}

/**
 * Expand @image references in user input.
 * Validates file extension, size limit, and returns ImageBlock content.
 */
export function expandImageReferences(
  input: string,
  cwd: string,
  maxImageBytes: number = DEFAULT_MAX_IMAGE_BYTES
): { text: string; images: ImageBlock[] } {
  const imageRegex = /@image\s+([^\s]+)/g;
  const images: ImageBlock[] = [];
  let match;

  while ((match = imageRegex.exec(input)) !== null) {
    const path = match[1];
    const fullPath = join(cwd, path);

    if (!existsSync(fullPath)) continue;

    const stat = statSync(fullPath);
    if (!stat.isFile()) continue;

    // Check extension
    const ext = extname(path).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) continue;

    // Check size limit
    if (stat.size > maxImageBytes) {
      // Skip oversized images — caller will be notified
      continue;
    }

    try {
      const buffer = readFileSync(fullPath);
      const base64 = buffer.toString('base64');
      const mediaType = IMAGE_MEDIA_TYPES[ext] || 'image/png';

      images.push({
        type: 'image',
        mediaType,
        base64,
        filePath: fullPath, // Store path for session persistence (not base64)
      });
    } catch {
      // Skip unreadable files
    }
  }

  // Remove @image references from text (keep the rest of the message)
  const text = input.replace(/@image\s+[^\s]+/g, '').trim();

  return { text, images };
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