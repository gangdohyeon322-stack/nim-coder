import { test } from 'node:test';
import assert from 'node:assert';
import { webFetchTool } from '../src/tools/web_fetch.ts';

test('web_fetch blocks localhost', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://localhost:8080/test' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('localhost') || result.includes('loopback'));
});

test('web_fetch blocks 127.0.0.1', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://127.0.0.1/secret' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('private') || result.includes('loopback'));
});

test('web_fetch blocks private IP 10.x.x.x', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://10.0.0.1/internal' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('private'));
});

test('web_fetch blocks private IP 192.168.x.x', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://192.168.1.1/admin' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('private'));
});

test('web_fetch blocks private IP 172.16-31.x.x', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://172.16.0.1/internal' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('private'));
});

test('web_fetch blocks link-local 169.254.x.x', async () => {
  const result = await webFetchTool.execute(
    { url: 'http://169.254.1.1/metadata' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('private') || result.includes('link-local'));
});

test('web_fetch blocks non-http protocols', async () => {
  const result = await webFetchTool.execute(
    { url: 'ftp://example.com/file' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('protocol') || result.includes('Invalid'));
});

test('web_fetch blocks file:// protocol', async () => {
  const result = await webFetchTool.execute(
    { url: 'file:///etc/passwd' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
});

test('web_fetch requires url parameter', async () => {
  const result = await webFetchTool.execute({}, {} as never);
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('url'));
});

test('web_fetch rejects invalid URL format', async () => {
  const result = await webFetchTool.execute(
    { url: 'not-a-valid-url' },
    {} as never
  );
  assert.ok(result.includes('Error:'));
  assert.ok(result.includes('Invalid') || result.includes('URL'));
});

test('web_fetch has correct metadata', () => {
  assert.strictEqual(webFetchTool.name, 'web_fetch');
  assert.strictEqual(webFetchTool.metadata.readOnly, true);
  assert.strictEqual(webFetchTool.metadata.risk, 'low');
  assert.strictEqual(webFetchTool.metadata.source, 'builtin');
});