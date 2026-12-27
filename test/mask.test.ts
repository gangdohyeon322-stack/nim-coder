import { test } from 'node:test';
import assert from 'node:assert';
import { maskSecret, maskKey } from '../src/mask.ts';

test('maskSecret masks NVIDIA NIM keys', () => {
  const key = 'nvapi-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz';
  const masked = maskSecret(`API key: ${key} expired`);
  assert.ok(masked.includes('nvapi-***'));
  assert.ok(!masked.includes(key));
});

test('maskSecret masks Anthropic keys', () => {
  const key = 'sk-ant-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz';
  const masked = maskSecret(`Key: ${key}`);
  assert.ok(masked.includes('sk-ant***'));
  assert.ok(!masked.includes(key));
});

test('maskSecret masks OpenAI keys', () => {
  const key = 'sk-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz';
  const masked = maskSecret(`Token: ${key}`);
  assert.ok(masked.includes('sk-abc***'));
  assert.ok(!masked.includes(key));
});

test('maskSecret leaves non-secrets unchanged', () => {
  const text = 'This is a normal message with no secrets.';
  assert.strictEqual(maskSecret(text), text);
});

test('maskKey masks short keys completely', () => {
  assert.strictEqual(maskKey('short'), '***');
  assert.strictEqual(maskKey('1234567890'), '***');
});

test('maskKey masks long keys with prefix/suffix', () => {
  const key = 'nvapi-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz';
  const masked = maskKey(key);
  assert.strictEqual(masked, 'nvapi-***vwx234yz'.slice(0, 6) + '***' + key.slice(-4));
  assert.ok(masked.startsWith('nvapi-'));
  assert.ok(masked.endsWith(key.slice(-4)));
});

test('maskSecret handles multiple secrets in one string', () => {
  const text = 'Keys: nvapi-abc123def456ghi789 and sk-ant-xyz789abc123def456';
  const masked = maskSecret(text);
  assert.ok(!masked.includes('nvapi-abc123def456'));
  assert.ok(!masked.includes('sk-ant-xyz789abc123'));
});