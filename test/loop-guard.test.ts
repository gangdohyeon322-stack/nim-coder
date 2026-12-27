import { test } from 'node:test';
import assert from 'node:assert';
import { createLoopGuard, checkLoop, resetLoopGuard } from '../src/loop-guard.ts';

test('checkLoop detects repeated identical calls', () => {
  const guard = createLoopGuard(3);
  const args = { path: '/test/file.txt' };

  // First call
  let result = checkLoop(guard, 'read_file', args, null);
  assert.strictEqual(result.shouldStop, false);

  // Second call (same)
  result = checkLoop(guard, 'read_file', args, null);
  assert.strictEqual(result.shouldStop, false);

  // Third call (same) - should stop
  result = checkLoop(guard, 'read_file', args, null);
  assert.strictEqual(result.shouldStop, true);
  assert.ok(result.reason?.includes('Loop detected'));
});

test('checkLoop resets on different call', () => {
  const guard = createLoopGuard(3);
  const args1 = { path: '/file1.txt' };
  const args2 = { path: '/file2.txt' };

  checkLoop(guard, 'read_file', args1, null);
  checkLoop(guard, 'read_file', args1, null);

  // Different args should reset
  const result = checkLoop(guard, 'read_file', args2, null);
  assert.strictEqual(result.shouldStop, false);
});

test('resetLoopGuard clears state', () => {
  const guard = createLoopGuard(3);
  const args = { path: '/test.txt' };

  checkLoop(guard, 'read_file', args, null);
  checkLoop(guard, 'read_file', args, null);

  resetLoopGuard(guard);

  const result = checkLoop(guard, 'read_file', args, null);
  assert.strictEqual(result.shouldStop, false);
});