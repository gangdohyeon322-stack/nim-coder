import { test } from 'node:test';
import assert from 'node:assert';
import { UndoManager } from '../src/undo.ts';

test('UndoManager beginTurn separates turn groups', () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'content1');
  mgr.push('file2.txt', 'content2');

  mgr.beginTurn();
  mgr.push('file3.txt', 'content3');

  assert.strictEqual(mgr.size(), 3);
  assert.strictEqual(mgr.listPaths().length, 3);
});

test('UndoManager undo works within current turn', async () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'old content');

  // Simulate modification
  const result = await mgr.undo();
  assert.ok(result);
  assert.strictEqual(result.path, 'file1.txt');
});

test('UndoManager undo falls back to previous turns', async () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'old1');

  mgr.beginTurn();
  mgr.push('file2.txt', 'old2');

  // Current turn is empty, should fall back to previous
  const result = await mgr.undo();
  assert.ok(result);
  assert.strictEqual(result.path, 'file2.txt');
});

test('UndoManager listTurns shows available turns', () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'content');

  mgr.beginTurn();
  mgr.push('file2.txt', 'content');

  const turns = mgr.listTurns();
  assert.strictEqual(turns.length, 2);
  assert.strictEqual(turns[0].fileCount, 1);
  assert.strictEqual(turns[1].fileCount, 1);
});

test('UndoManager rewindToTurn restores multiple files', async () => {
  const mgr = new UndoManager();

  mgr.beginTurn(); // turn 0
  mgr.push('file1.txt', 'old1');

  mgr.beginTurn(); // turn 1
  mgr.push('file2.txt', 'old2');

  mgr.beginTurn(); // turn 2 (current)
  mgr.push('file3.txt', 'old3');

  // Rewind to turn 1 — should restore file2 and file3
  const result = await mgr.rewindToTurn(1);
  assert.ok(result.restored.length > 0 || result.deleted.length > 0);
});

test('UndoManager clear removes all turns', () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'content');

  mgr.beginTurn();
  mgr.push('file2.txt', 'content');

  mgr.clear();
  assert.strictEqual(mgr.size(), 0);
  assert.strictEqual(mgr.listTurns().length, 0);
});

test('UndoManager pushIfExists handles non-existent files', () => {
  const mgr = new UndoManager();
  mgr.beginTurn();

  // Non-existent file — should push null content (undo = delete)
  mgr.pushIfExists('/nonexistent/file.txt');
  assert.strictEqual(mgr.size(), 1);
});

test('UndoManager size counts current + all turns', () => {
  const mgr = new UndoManager();

  mgr.beginTurn();
  mgr.push('file1.txt', 'c1');
  mgr.push('file2.txt', 'c2');

  mgr.beginTurn();
  mgr.push('file3.txt', 'c3');

  assert.strictEqual(mgr.size(), 3);
});