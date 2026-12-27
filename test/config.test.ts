import { test } from 'node:test';
import assert from 'node:assert';
import { loadConfig, getApiKey } from '../src/config.ts';

test('loadConfig returns defaults when no file exists', () => {
  const config = loadConfig();
  assert.strictEqual(config.activeProfile, 'nim');
  assert.strictEqual(config.approval, 'safe');
  assert.strictEqual(config.maxTurns, 20);
});

test('loadConfig merges CLI overrides', () => {
  const config = loadConfig({ approval: 'auto', maxTurns: 10 });
  assert.strictEqual(config.approval, 'auto');
  assert.strictEqual(config.maxTurns, 10);
});

test('getApiKey returns undefined for unknown provider', () => {
  const config = loadConfig();
  const key = getApiKey('unknown', config.providers);
  assert.strictEqual(key, undefined);
});