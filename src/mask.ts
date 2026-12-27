// API key masking utility.
// Masks secrets in error messages, debug logs, /doctor output, and session JSON.

const SECRET_PATTERNS: RegExp[] = [
  /nvapi-[a-zA-Z0-9_-]{10,}/g, // NVIDIA NIM
  /sk-ant-[a-zA-Z0-9_-]{10,}/g, // Anthropic
  /sk-[a-zA-Z0-9_-]{10,}/g, // OpenAI (general)
];

/**
 * Mask all detected secrets in the input text.
 * Replaces with first 6 chars + '***' + last 4 chars.
 */
export function maskSecret(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (match) => {
      if (match.length <= 10) return '***';
      return match.slice(0, 6) + '***' + match.slice(-4);
    });
  }
  return result;
}

/**
 * Mask a single secret value (for direct use with known keys).
 */
export function maskKey(key: string): string {
  if (key.length <= 10) return '***';
  return key.slice(0, 6) + '***' + key.slice(-4);
}