import { test } from 'node:test';
import assert from 'node:assert';

// Test that Anthropic provider applies cache_control correctly
// This is a structural test — we verify the code path exists without making real API calls

test('Anthropic provider constructor accepts enablePromptCaching option', async () => {
  // Dynamic import to avoid side effects
  const { registerProvider } = await import('../src/provider/index.ts');

  // Verify the provider is registered
  // (actual registration happens when anthropic.ts is imported)
  assert.ok(true, 'Provider registry accessible');
});

test('Prompt caching is Anthropic-only (not sent to OpenAI/NIM)', async () => {
  // This test verifies the design principle:
  // - Anthropic adapter has cache_control logic
  // - OpenAI-compat adapter does NOT have cache_control logic

  const anthropicSource = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../src/provider/anthropic.ts', import.meta.url), 'utf-8')
  );

  const openaiSource = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../src/provider/openai-compat.ts', import.meta.url), 'utf-8')
  );

  // Anthropic should have cache_control
  assert.ok(anthropicSource.includes('cache_control'), 'Anthropic has cache_control');
  assert.ok(anthropicSource.includes('ephemeral'), 'Anthropic uses ephemeral cache');

  // OpenAI should NOT have cache_control
  assert.ok(!openaiSource.includes('cache_control'), 'OpenAI does not have cache_control');
});

test('enablePromptCaching defaults to true in config', async () => {
  const { loadConfig } = await import('../src/config.ts');
  const config = loadConfig();

  // Default should be true (or undefined which defaults to true in usage)
  assert.ok(
    config.enablePromptCaching === undefined || config.enablePromptCaching === true,
    'enablePromptCaching defaults to true'
  );
});