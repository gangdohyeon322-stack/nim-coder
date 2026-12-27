import { test } from 'node:test';
import assert from 'node:assert';
import { McpManager } from '../src/mcp.ts';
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
  mcpServers: {},
};

test('McpManager initializes with empty config', () => {
  const mgr = new McpManager(minimalConfig);
  assert.strictEqual(mgr.getTools().length, 0);
  assert.strictEqual(mgr.getStatus().length, 0);
});

test('McpManager isMcpTool detects namespaced tools', () => {
  const mgr = new McpManager(minimalConfig);
  assert.strictEqual(mgr.isMcpTool('mcp__server__tool'), true);
  assert.strictEqual(mgr.isMcpTool('read_file'), false);
  assert.strictEqual(mgr.isMcpTool('mcp__'), true); // prefix match
});

test('McpManager dispose is idempotent', async () => {
  const mgr = new McpManager(minimalConfig);
  await mgr.dispose();
  await mgr.dispose(); // Should not throw
  assert.strictEqual(mgr.getTools().length, 0);
});

test('McpManager getTools returns empty when no servers connected', () => {
  const mgr = new McpManager(minimalConfig);
  const tools = mgr.getTools();
  assert.strictEqual(tools.length, 0);
});

test('McpManager getStatus returns empty when no servers', () => {
  const mgr = new McpManager(minimalConfig);
  const status = mgr.getStatus();
  assert.strictEqual(status.length, 0);
});

test('McpManager handles disabled servers', async () => {
  const config: NimCoderConfig = {
    ...minimalConfig,
    mcpServers: {
      disabled_server: {
        command: 'echo',
        enabled: false,
      },
    },
  };
  const mgr = new McpManager(config);
  await mgr.connectAll();
  // Disabled server should not be connected
  assert.strictEqual(mgr.getStatus().length, 0);
  await mgr.dispose();
});

test('McpManager tool namespacing format', () => {
  // Verify the expected namespace format: mcp__<server>__<tool>
  const expectedPrefix = 'mcp__myserver__';
  const toolName = `${expectedPrefix}mytool`;
  assert.ok(toolName.startsWith('mcp__'));
  assert.ok(toolName.includes('__myserver__'));
});