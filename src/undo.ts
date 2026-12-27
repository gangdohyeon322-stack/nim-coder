// In-memory backup stack for /undo. Each entry snapshots the previous file content
// before a write_file/edit operation. Popped one step at a time.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import type { UndoStack } from './types.ts';
import { atomicWrite } from './fsx.ts';

interface UndoEntry {
  path: string;
  content: string | null; // null means the file did not exist before (undo = delete)
}

export class UndoManager implements UndoStack {
  private stack: UndoEntry[] = [];

  /** Push a snapshot of the file at path BEFORE it is modified. */
  push(path: string, content: string): void {
    this.stack.push({ path, content });
  }

  /**
   * Push a snapshot for a file that may or may not exist.
   * Call before write_file so undo can restore or delete.
   */
  pushIfExists(path: string): void {
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf-8');
      this.stack.push({ path, content });
    } else {
      this.stack.push({ path, content: null });
    }
  }

  /**
   * Undo the most recent change: restore the top snapshot to disk and pop it.
   * Returns info about what was restored, or null if the stack is empty.
   */
  async undo(): Promise<{ path: string; restored: string } | null> {
    const entry = this.stack.pop();
    if (!entry) return null;

    if (entry.content === null) {
      // File did not exist before — delete it now
      if (existsSync(entry.path)) {
        unlinkSync(entry.path);
      }
      return { path: entry.path, restored: '(file deleted)' };
    }

    atomicWrite(entry.path, entry.content);
    return { path: entry.path, restored: entry.content.slice(0, 200) };
  }

  /** Number of undoable steps available. */
  size(): number {
    return this.stack.length;
  }

  /** Clear the whole stack. */
  clear(): void {
    this.stack = [];
  }

  /** List paths in the stack (most recent first) for /diff-style summaries. */
  listPaths(): string[] {
    return this.stack.map((e) => e.path).reverse();
  }
}