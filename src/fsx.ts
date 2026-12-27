// Shared file-safety utilities: atomic write, newline normalization, binary detection.

import { writeFileSync, readFileSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

/** Detect binary content: null byte present, or common binary extensions. */
export function isBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true;
  return false;
}

export function hasBinaryExtension(path: string): boolean {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  const binaryExts = [
    '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp',
    '.zip', '.gz', '.tar', '.7z', '.rar', '.bz2',
    '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.obj',
    '.pdf', '.woff', '.woff2', '.ttf', '.eot',
    '.mp3', '.mp4', '.avi', '.mov', '.wav', '.flac',
    '.pyc', '.pyo', '.class', '.wasm', '.db', '.sqlite',
  ];
  return binaryExts.includes(ext);
}

/** Detect the dominant line ending of a file: CRLF if any line ends with \r\n, else LF. */
export function detectLineEnding(content: string): '\r\n' | '\n' {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

/** Normalize all line endings to \n for comparison purposes. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** Read a text file, returning null if missing or binary. */
export function readTextFile(path: string): { content: string; lineEnding: '\r\n' | '\n' } | null {
  if (!existsSync(path)) return null;
  const buffer = readFileSync(path);
  if (isBinary(buffer)) return null;
  const content = buffer.toString('utf-8');
  return { content, lineEnding: detectLineEnding(content) };
}

/**
 * Atomic write: write to a temp file in the same directory, then rename over the target.
 * On Windows rename() overwrites existing files atomically at the FS level.
 * On failure the temp file is removed.
 */
export function atomicWrite(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  const tmpPath = join(dir, `${targetPath.split(/[\\/]/).pop()}.tmp-${randomBytes(4).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, 'utf-8');
    renameSync(tmpPath, targetPath);
  } catch (error) {
    // Clean up temp file
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw error;
  }
}

/**
 * Atomically write text preserving the original file's line-ending style.
 * The content argument uses \n internally; it is converted to the original style.
 */
export function atomicWritePreservingNewlines(
  targetPath: string,
  contentWithLF: string,
  originalLineEnding: '\r\n' | '\n'
): void {
  const content =
    originalLineEnding === '\r\n'
      ? contentWithLF.replace(/\n/g, '\r\n')
      : contentWithLF;
  atomicWrite(targetPath, content);
}