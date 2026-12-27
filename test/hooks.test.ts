import { test } from 'node:test';
import assert from 'node:assert';
import { runPostEditHooks, loadProjectHooks, type HookContext } from '../src/hooks.ts';

test('runPostEditHooks returns empty array when no hooks configured', async () => {
  const ctx: HookContext = {
    cwd: process.cwd(),
    config: {},
    trustLocalHooks: false,
  };
  const results = await runPostEditHooks(ctx);
  assert.strictEqual(results.length, 0);
});

test('runPostEditHooks runs successful hook', async () => {
  const ctx: HookContext = {
    cwd: process.cwd(),
    config: { postEdit: ['echo "hook ok"'] },
    trustLocalHooks: false,
  };
  const results = await runPostEditHooks(ctx);
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].success, true);
  assert.ok(results[0].output.includes('hook ok'));
});

test('runPostEditHooks handles failing hook', async () => {
  const ctx: HookContext = {
    cwd: process.cwd(),
    config: { postEdit: ['exit 1'] },
    trustLocalHooks: false,
  };
  const results = await runPostEditHooks(ctx);
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].success, false);
});

test('runPostEditHooks stops after 3 consecutive failures', async () => {
  const ctx: HookContext = {
    cwd: process.cwd(),
    config: { postEdit: ['exit 1', 'exit 1', 'exit 1', 'echo ok'] },
    trustLocalHooks: false,
  };
  const results = await runPostEditHooks(ctx);
  assert.strictEqual(results.length, 4);
  // First 3 fail, 4th is skipped due to consecutive failures
  assert.strictEqual(results[3].success, false);
  assert.ok(results[3].output.includes('Skipped'));
});

test('loadProjectHooks returns null when no hooks file exists', () => {
  const result = loadProjectHooks('/nonexistent/path');
  assert.strictEqual(result, null);
});

test('runPostEditHooks emits events', async () => {
  const events: Array<{ type: string }> = [];
  const ctx: HookContext = {
    cwd: process.cwd(),
    config: { postEdit: ['echo test'] },
    trustLocalHooks: false,
    onEvent: (event) => events.push(event),
  };
  await runPostEditHooks(ctx);
  assert.ok(events.some((e) => e.type === 'hookStart'));
  assert.ok(events.some((e) => e.type === 'hookEnd'));
});