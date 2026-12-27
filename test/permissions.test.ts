import { test } from 'node:test';
import assert from 'node:assert';
import { evaluatePermission, isCatastrophic, isDangerousGit, isReadonlyGit, matchPattern, extractPatternKey } from '../src/permissions.ts';
import type { RuntimeState, ToolMetadata } from '../src/types.ts';
import type { NimCoderConfig } from '../src/config.ts';

const minimalConfig: NimCoderConfig = {
  providers: {},
  profiles: {},
  activeProfile: 'test',
  fallbackModels: [],
  agentModels: {},
  providerConcurrency: {},
  approval: 'ask',
  maxTurns: 20,
  maxSubagents: 2,
  timeoutMs: 60000,
  maxOutputBytes: 16384,
};

const readOnlyMeta: ToolMetadata = { readOnly: true, risk: 'none', source: 'builtin' };
const writeMeta: ToolMetadata = { readOnly: false, risk: 'low', source: 'builtin' };
const askState: RuntimeState = { approvalMode: 'ask', planMode: false };
const autoEditState: RuntimeState = { approvalMode: 'auto-edit', planMode: false };
const autoState: RuntimeState = { approvalMode: 'auto', planMode: false };
const bypassState: RuntimeState = { approvalMode: 'bypass', planMode: false };
const planState: RuntimeState = { approvalMode: 'ask', planMode: true };

test('catastrophic commands are always blocked (even bypass)', () => {
  assert.strictEqual(isCatastrophic('rm -rf /'), true);
  assert.strictEqual(isCatastrophic('rm -rf /home'), true);
  assert.strictEqual(isCatastrophic('rm -rf ~'), true);
  assert.strictEqual(isCatastrophic('rd /s /q C:\\'), true);
  assert.strictEqual(isCatastrophic('format C:'), true);
  assert.strictEqual(isCatastrophic('mkfs.ext4 /dev/sda1'), true);
  assert.strictEqual(isCatastrophic('ls -la'), false);
  assert.strictEqual(isCatastrophic('git status'), false);

  // Even in bypass mode, catastrophic is blocked
  const result = evaluatePermission(
    'run_command',
    { command: 'rm -rf /' },
    writeMeta,
    bypassState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'block');
});

test('dangerous git commands require ask even in bypass', () => {
  assert.strictEqual(isDangerousGit('git reset --hard'), true);
  assert.strictEqual(isDangerousGit('git push --force'), true);
  assert.strictEqual(isDangerousGit('git push -f'), true);
  assert.strictEqual(isDangerousGit('git clean -fd'), true);
  assert.strictEqual(isDangerousGit('git status'), false);
  assert.strictEqual(isDangerousGit('git log'), false);

  const result = evaluatePermission(
    'run_command',
    { command: 'git reset --hard' },
    writeMeta,
    bypassState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'ask');
});

test('read-only git commands are always allowed', () => {
  assert.strictEqual(isReadonlyGit('git status'), true);
  assert.strictEqual(isReadonlyGit('git diff'), true);
  assert.strictEqual(isReadonlyGit('git log'), true);
  assert.strictEqual(isReadonlyGit('git push'), false);
});

test('plan mode blocks write tools', () => {
  const result = evaluatePermission(
    'write_file',
    { path: 'test.txt', content: 'hello' },
    writeMeta,
    planState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'block');
});

test('plan mode allows read-only tools', () => {
  const result = evaluatePermission(
    'read_file',
    { path: 'test.txt' },
    readOnlyMeta,
    planState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'allow');
});

test('ask mode: read-only allowed, write requires ask', () => {
  const readResult = evaluatePermission('read_file', { path: 'x' }, readOnlyMeta, askState, minimalConfig, new Set(), process.cwd());
  assert.strictEqual(readResult, 'allow');

  const writeResult = evaluatePermission('write_file', { path: 'x', content: 'y' }, writeMeta, askState, minimalConfig, new Set(), process.cwd());
  assert.strictEqual(writeResult, 'ask');
});

test('auto-edit mode: cwd-internal write allowed, run_command asks', () => {
  const writeResult = evaluatePermission(
    'write_file',
    { path: 'src/test.txt', content: 'hello' },
    writeMeta,
    autoEditState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(writeResult, 'allow');

  const cmdResult = evaluatePermission(
    'run_command',
    { command: 'npm test' },
    writeMeta,
    autoEditState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(cmdResult, 'ask');
});

test('auto mode: everything allowed except catastrophic/dangerous', () => {
  const writeResult = evaluatePermission(
    'write_file',
    { path: 'src/test.txt', content: 'hello' },
    writeMeta,
    autoState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(writeResult, 'allow');

  const cmdResult = evaluatePermission(
    'run_command',
    { command: 'npm test' },
    writeMeta,
    autoState,
    minimalConfig,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(cmdResult, 'allow');
});

test('deny rules take priority over everything', () => {
  const configWithDeny = { ...minimalConfig, permissions: { deny: ['read_file'] } };
  const result = evaluatePermission(
    'read_file',
    { path: 'secret.txt' },
    readOnlyMeta,
    bypassState,
    configWithDeny,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'block');
});

test('allow rules work with pattern matching', () => {
  const configWithAllow = { ...minimalConfig, permissions: { allow: ['run_command(npm test)'] } };
  const result = evaluatePermission(
    'run_command',
    { command: 'npm test' },
    writeMeta,
    askState,
    configWithAllow,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'allow');
});

test('ask rules work with pattern matching', () => {
  const configWithAsk = { ...minimalConfig, permissions: { ask: ['run_command(git push *)'] } };
  const result = evaluatePermission(
    'run_command',
    { command: 'git push origin main' },
    writeMeta,
    autoState,
    configWithAsk,
    new Set(),
    process.cwd()
  );
  assert.strictEqual(result, 'ask');
});

test('session auto-approved allows without asking', () => {
  const sessionSet = new Set(['write_file']);
  const result = evaluatePermission(
    'write_file',
    { path: 'test.txt', content: 'hello' },
    writeMeta,
    askState,
    minimalConfig,
    sessionSet,
    process.cwd()
  );
  assert.strictEqual(result, 'allow');
});

test('matchPattern handles tool name only', () => {
  assert.strictEqual(matchPattern('read_file', 'read_file', {}), true);
  assert.strictEqual(matchPattern('read_file', 'write_file', {}), false);
});

test('matchPattern handles tool(args) pattern', () => {
  assert.strictEqual(matchPattern('run_command(npm test)', 'run_command', { command: 'npm test' }), true);
  assert.strictEqual(matchPattern('run_command(npm *)', 'run_command', { command: 'npm install' }), true);
  assert.strictEqual(matchPattern('run_command(git push *)', 'run_command', { command: 'git push origin' }), true);
  assert.strictEqual(matchPattern('run_command(npm test)', 'run_command', { command: 'npm install' }), false);
});

test('extractPatternKey creates consistent keys', () => {
  const key1 = extractPatternKey('write_file', { path: 'src/test.ts', content: 'hello' });
  const key2 = extractPatternKey('write_file', { path: 'src/test.ts', content: 'hello' });
  assert.strictEqual(key1, key2);
  assert.ok(key1.includes('write_file'));
});

test('legacy safe/all maps to ask', async () => {
  // This tests the config normalization
  const { loadConfig } = await import('../src/config.ts');
  // We can't easily test the warning output, but we can test the normalization
  // by checking that loadConfig with no file returns 'ask'
  const config = loadConfig();
  assert.strictEqual(config.approval, 'ask');
});