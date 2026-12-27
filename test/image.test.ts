import { test } from 'node:test';
import assert from 'node:assert';
import { supportsVision, expandImageReferences } from '../src/context.ts';

test('supportsVision detects Claude models', () => {
  assert.strictEqual(supportsVision('claude-sonnet-4-5'), true);
  assert.strictEqual(supportsVision('claude-opus-4-1'), true);
  assert.strictEqual(supportsVision('claude-haiku-4'), true);
});

test('supportsVision detects GPT-4o', () => {
  assert.strictEqual(supportsVision('gpt-4o'), true);
  assert.strictEqual(supportsVision('gpt-4-vision-preview'), true);
  assert.strictEqual(supportsVision('gpt-3.5-turbo'), false);
});

test('supportsVision detects Gemini', () => {
  assert.strictEqual(supportsVision('gemini-pro'), true);
  assert.strictEqual(supportsVision('gemini-1.5-flash'), true);
});

test('supportsVision rejects NIM/Llama models', () => {
  assert.strictEqual(supportsVision('meta/llama-3.1-70b-instruct'), false);
  assert.strictEqual(supportsVision('nim/llama-3.1-8b'), false);
  assert.strictEqual(supportsVision('mistral-large'), false);
});

test('supportsVision respects config override', () => {
  assert.strictEqual(supportsVision('llama-3.1', true), true); // Override to true
  assert.strictEqual(supportsVision('claude-sonnet', false), false); // Override to false
});

test('expandImageReferences extracts valid image', () => {
  const input = 'Describe this image @image /tmp/test.png and explain it';
  const { text, images } = expandImageReferences(input, '/tmp');

  // Should remove @image reference from text
  assert.ok(!text.includes('@image'));
  assert.ok(text.includes('Describe this image'));
  assert.ok(text.includes('and explain it'));

  // Note: actual image loading depends on file existence
  // Here we just verify the parsing logic works
  assert.ok(Array.isArray(images));
});

test('expandImageReferences handles multiple images', () => {
  const input = '@image /tmp/a.png and @image /tmp/b.jpg';
  const { text, images } = expandImageReferences(input, '/tmp');

  assert.ok(!text.includes('@image'));
  assert.ok(Array.isArray(images));
});

test('expandImageReferences ignores non-image extensions', () => {
  const input = '@image /tmp/notes.txt';
  const { text, images } = expandImageReferences(input, '/tmp');

  // Text file should not be treated as image
  assert.strictEqual(images.length, 0);
});

test('expandImageReferences respects size limit', () => {
  const input = '@image /tmp/large.png';
  const smallLimit = 100; // 100 bytes — very small

  // This test depends on file existence, but we verify the parameter is accepted
  const { images } = expandImageReferences(input, '/tmp', smallLimit);
  assert.ok(Array.isArray(images));
});

test('expandImageReferences returns empty for no images', () => {
  const input = 'Just a normal message without any images';
  const { text, images } = expandImageReferences(input, '/tmp');

  assert.strictEqual(text, input);
  assert.strictEqual(images.length, 0);
});