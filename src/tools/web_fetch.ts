// web_fetch tool: read-only HTTP fetch with SSRF protection.
// Blocks private IPs, localhost, link-local addresses. Supports redirects with re-validation.

import type { ToolDefinition } from '../types.ts';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024; // 2MB
const FETCH_TIMEOUT_MS = 15000; // 15 seconds
const MAX_OUTPUT_BYTES = 16384; // 16KB output limit

// Private/reserved IP ranges (CIDR notation parsed manually)
const PRIVATE_RANGES = [
  { prefix: '10.', bits: 8 },
  { prefix: '172.16.', bits: 12 }, // 172.16.0.0/12 covers 172.16-31
  { prefix: '192.168.', bits: 16 },
  { prefix: '169.254.', bits: 16 }, // link-local
  { prefix: '127.', bits: 8 }, // loopback
  { prefix: '0.', bits: 8 }, // this network
];

// IPv6 private ranges
const IPV6_PRIVATE = ['::1', 'fe80:', 'fc00:', 'fd00:'];

/**
 * Check if an IP address is private/reserved.
 */
function isPrivateIP(ip: string): boolean {
  // IPv6 checks
  if (ip.includes(':')) {
    return IPV6_PRIVATE.some((prefix) => ip.toLowerCase().startsWith(prefix));
  }

  // IPv4 checks
  if (isIP(ip) !== 4) return false;

  // Check private ranges
  for (const range of PRIVATE_RANGES) {
    if (ip.startsWith(range.prefix)) return true;
  }

  // 172.16.0.0/12 special case: 172.16.x.x through 172.31.x.x
  if (ip.startsWith('172.')) {
    const secondOctet = parseInt(ip.split('.')[1], 10);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }

  return false;
}

/**
 * Validate a URL against SSRF rules.
 * Returns the resolved IP if safe, throws if blocked.
 */
async function validateUrl(url: string): Promise<string> {
  const parsed = new URL(url);

  // Only allow http/https
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Blocked protocol: ${parsed.protocol} (only http/https allowed)`);
  }

  const hostname = parsed.hostname;

  // Block localhost variants
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
    throw new Error('Blocked: localhost/loopback address');
  }

  // If hostname is already an IP, check directly
  if (isIP(hostname)) {
    if (isPrivateIP(hostname)) {
      throw new Error(`Blocked: private IP address ${hostname}`);
    }
    return hostname;
  }

  // Resolve hostname to IP
  try {
    const addresses = await lookup(hostname, { all: true });
    for (const addr of addresses) {
      if (isPrivateIP(addr.address)) {
        throw new Error(`Blocked: ${hostname} resolves to private IP ${addr.address}`);
      }
    }
    return addresses[0]?.address || hostname;
  } catch (error) {
    if ((error as Error).message.startsWith('Blocked:')) throw error;
    throw new Error(`DNS resolution failed for ${hostname}: ${(error as Error).message}`);
  }
}

/**
 * Strip HTML tags and extract readable text.
 */
function htmlToText(html: string): string {
  // Remove script and style elements
  let text = html.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

  // Remove HTML comments
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // Replace common block elements with newlines
  text = text.replace(/<\/(p|div|br|h[1-6]|li|tr|td|th)>/gi, '\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');

  // Remove all remaining HTML tags
  text = text.replace(/<[^>]+>/g, '');

  // Decode common HTML entities
  text = text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');

  // Collapse whitespace
  text = text.replace(/\n\s*\n/g, '\n\n');
  text = text.replace(/[ \t]+/g, ' ');

  return text.trim();
}

/**
 * Truncate output to MAX_OUTPUT_BYTES, keeping head and tail.
 */
function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_BYTES) return text;

  const half = Math.floor(MAX_OUTPUT_BYTES / 2);
  const omitted = text.length - MAX_OUTPUT_BYTES;

  return (
    text.slice(0, half) +
    `\n\n...[${omitted} bytes omitted]...\n\n` +
    text.slice(-half)
  );
}

export const webFetchTool: ToolDefinition = {
  name: 'web_fetch',
  description:
    'Fetch content from a URL (http/https only). Returns text content with HTML stripped. ' +
    'SSRF protection blocks localhost, private IPs, and link-local addresses. ' +
    'Output limited to 16KB.',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The URL to fetch (http or https only)',
      },
    },
    required: ['url'],
  },
  metadata: { readOnly: true, risk: 'low', source: 'builtin' },

  async execute(args: Record<string, unknown>): Promise<string> {
    const url = args.url as string;
    if (!url) {
      return 'Error: url is required';
    }

    // Validate URL format
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return `Error: Invalid URL format: ${url}`;
    }

    // SSRF validation
    try {
      await validateUrl(url);
    } catch (error) {
      return `Error: ${(error as Error).message}`;
    }

    // Fetch with timeout and size limit
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'manual', // Handle redirects manually for SSRF re-validation
        headers: {
          'User-Agent': 'nim-coder/0.1.0',
          Accept: 'text/html,application/xhtml+xml,text/plain,*/*',
        },
      });

      // Handle redirects (up to 5)
      let currentResponse = response;
      let redirectCount = 0;
      const maxRedirects = 5;

      while (
        currentResponse.status >= 300 &&
        currentResponse.status < 400 &&
        redirectCount < maxRedirects
      ) {
        const location = currentResponse.headers.get('location');
        if (!location) break;

        // Resolve relative redirects
        const redirectUrl = new URL(location, url).href;

        // Re-validate redirect target
        try {
          await validateUrl(redirectUrl);
        } catch (error) {
          return `Error: Redirect blocked: ${(error as Error).message}`;
        }

        currentResponse = await fetch(redirectUrl, {
          signal: controller.signal,
          redirect: 'manual',
          headers: {
            'User-Agent': 'nim-coder/0.1.0',
            Accept: 'text/html,application/xhtml+xml,text/plain,*/*',
          },
        });
        redirectCount++;
      }

      if (!currentResponse.ok) {
        return `Error: HTTP ${currentResponse.status} ${currentResponse.statusText}`;
      }

      // Check content length before reading
      const contentLength = currentResponse.headers.get('content-length');
      if (contentLength && parseInt(contentLength, 10) > MAX_DOWNLOAD_BYTES) {
        return `Error: Response too large (${contentLength} bytes > ${MAX_DOWNLOAD_BYTES} byte limit)`;
      }

      // Read with size limit
      const reader = currentResponse.body?.getReader();
      if (!reader) {
        return 'Error: No response body';
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        totalBytes += value.length;
        if (totalBytes > MAX_DOWNLOAD_BYTES) {
          reader.cancel();
          return `Error: Response exceeded ${MAX_DOWNLOAD_BYTES} byte limit during download`;
        }
        chunks.push(value);
      }

      const buffer = Buffer.concat(chunks);
      const contentType = currentResponse.headers.get('content-type') || '';

      let output: string;
      if (contentType.includes('text/html')) {
        output = htmlToText(buffer.toString('utf-8'));
      } else if (contentType.includes('text/') || contentType.includes('application/json')) {
        output = buffer.toString('utf-8');
      } else {
        output = `[Binary content: ${contentType}, ${buffer.length} bytes]`;
      }

      // Truncate output
      output = truncateOutput(output);

      return output || '(empty response)';
    } catch (error) {
      const err = error as Error;
      if (err.name === 'AbortError') {
        return `Error: Request timed out after ${FETCH_TIMEOUT_MS / 1000}s`;
      }
      return `Error fetching URL: ${err.message}`;
    } finally {
      clearTimeout(timeout);
    }
  },
};