// Turn-grouped undo manager for multi-step /rewind.
// Tracks file snapshots per turn, supports restoring/deleting created files,
// and limits storage to text files under 1MB.

import { existsSync, readFileSync, unlinkSync, statSync } from 'node:fs';
import type { UndoStack } from './types.ts';
import { atomicWrite } from './fsx.ts';

const MAX_FILE_SIZE = 1 * 1024 * 1024; // 1MB
const MAX_TURNS = 30;

interface UndoEntry {
  path: string;
  content: string | null; // null = file did not exist before (undo = delete)
  sizeExceeded?: boolean;
}

interface TurnSnapshot {
  turnIndex: number;
  entries: UndoEntry[];
}

export class UndoManager implements UndoStack {
  private turns: TurnSnapshot[] = [];
  private currentTurn: UndoEntry[] = [];
  private turnCounter = 0;

  /** Start a new turn group. Called by agent.ts before each LLM turn. */
  beginTurn(): void {
    // Flush current turn if it has entries
    if (this.currentTurn.length > 0) {
      this.turns.push({ turnIndex: this.turnCounter, entries: this.currentTurn });
      this.currentTurn = [];
      this.turnCounter++;

      // Trim old turns beyond MAX_TURNS
      if (this.turns.length > MAX_TURNS) {
        this.turns = this.turns.slice(-MAX_TURNS);
      }
    }
  }

  /** Push a snapshot of the file at path BEFORE it is modified. */
  push(path: string, content: string): void {
    // Size check
    if (content.length > MAX_FILE_SIZE) {
      this.currentTurn.push({ path, content: null, sizeExceeded: true });
      return;
    }
    this.currentTurn.push({ path, content });
  }

  /**
   * Push a snapshot for a file that may or may not exist.
   * Call before write_file so undo can restore or delete.
   */
  pushIfExists(path: string): void {
    if (!existsSync(path)) {
      this.currentTurn.push({ path, content: null });
      return;
    }

    // Size check on existing file
    try {
      const stat = statSync(path);
      if (stat.size > MAX_FILE_SIZE) {
        this.currentTurn.push({ path, content: null, sizeExceeded: true });
        return;
      }
      const content = readFileSync(path, 'utf-8');
      this.currentTurn.push({ path, content });
    } catch {
      this.currentTurn.push({ path, content: null });
    }
  }

  /**
   * Undo the most recent change: restore the top snapshot to disk and pop it.
   * Works within the current turn first, then previous turns.
   */
  async undo(): Promise<{ path: string; restored: string } | null> {
    // Try current turn first
    const entry = this.currentTurn.pop();
    if (entry) {
      return this.restoreEntry(entry);
    }

    // Try previous turns (reverse order)
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const turn = this.turns[i];
      const prevEntry = turn.entries.pop();
      if (prevEntry) {
        // Remove empty turns
        if (turn.entries.length === 0) {
          this.turns.splice(i, 1);
        }
        return this.restoreEntry(prevEntry);
      }
    }

    return null;
  }

  private async restoreEntry(entry: UndoEntry): Promise<{ path: string; restored: string }> {
    if (entry.sizeExceeded) {
      return { path: entry.path, restored: '(file too large to restore)' };
    }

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

  /**
   * Rewind to a specific turn index. Restores all files modified in that turn
   * and all turns after it.
   */
  async rewindToTurn(turnIndex: number): Promise<{ restored: string[]; deleted: string[] }> {
    const restored: string[] = [];
    const deleted: string[] = [];

    // Collect all entries from turnIndex onwards (reverse order)
    const entriesToRestore: UndoEntry[] = [];

    // Current turn entries after turnIndex
    for (const entry of this.currentTurn) {
      entriesToRestore.push(entry);
    }

    // Previous turns from turnIndex onwards (reverse)
    for (let i = this.turns.length - 1; i >= 0; i--) {
      if (this.turns[i].turnIndex >= turnIndex) {
        entriesToRestore.push(...this.turns[i].entries.reverse());
      }
    }

    // Restore in reverse order (last modified first)
    for (const entry of entriesToRestore) {
      if (entry.sizeExceeded) continue;

      if (entry.content === null) {
        if (existsSync(entry.path)) {
          unlinkSync(entry.path);
          deleted.push(entry.path);
        }
      } else {
        atomicWrite(entry.path, entry.content);
        restored.push(entry.path);
      }
    }

    // Clear all turns from turnIndex onwards
    this.currentTurn = [];
    this.turns = this.turns.filter((t) => t.turnIndex < turnIndex);

    return { restored, deleted };
  }

  /** List all available turn indices for /rewind. */
  listTurns(): Array<{ turnIndex: number; fileCount: number; paths: string[] }> {
    const result: Array<{ turnIndex: number; fileCount: number; paths: string[] }> = [];

    if (this.currentTurn.length > 0) {
      result.push({
        turnIndex: this.turnCounter,
        fileCount: this.currentTurn.length,
        paths: this.currentTurn.map((e) => e.path),
      });
    }

    for (const turn of this.turns) {
      result.push({
        turnIndex: turn.turnIndex,
        fileCount: turn.entries.length,
        paths: turn.entries.map((e) => e.path),
      });
    }

    return result;
  }

  /** Number of undoable steps available (current + all turns). */
  size(): number {
    return this.currentTurn.length + this.turns.reduce((sum, t) => sum + t.entries.length, 0);
  }

  /** Clear the whole stack. */
  clear(): void {
    this.turns = [];
    this.currentTurn = [];
    this.turnCounter = 0;
  }

  /** List paths in the stack (most recent first) for /diff-style summaries. */
  listPaths(): string[] {
    const all: string[] = [...this.currentTurn.map((e) => e.path)];
    for (let i = this.turns.length - 1; i >= 0; i--) {
      all.push(...this.turns[i].entries.map((e) => e.path));
    }
    return all;
  }
}