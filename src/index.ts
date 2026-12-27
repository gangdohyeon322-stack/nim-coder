#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadConfig, getActiveProfile, getApiKey } from './config.ts';
import { Agent } from './agent.ts';
import { createSession, saveSession, loadSession, loadLastSession } from './session.ts';
import { startTUI } from './tui/app.tsx';
import { maskSecret } from './mask.ts';
import type { InternalMessage } from './types.ts';

const { values: flags, positionals } = parseArgs({
  options: {
    provider: { type: 'string', short: 'p' },
    profile: { type: 'string', short: 'P' },
    model: { type: 'string', short: 'm' },
    approval: { type: 'string', short: 'a' },
    auto: { type: 'boolean' },
    resume: { type: 'string', short: 'r' },
    print: { type: 'string', short: 's' },
    'no-stream': { type: 'boolean' },
    'list-models': { type: 'boolean' },
    'max-turns': { type: 'string' },
    lang: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
  allowPositionals: true,
});

if (flags.help) {
  console.log(`
nim-coder — Multi-provider terminal coding agent

Usage: nim-coder [options] [prompt]

Options:
  -p, --provider <name>    Provider to use (anthropic, openai, nim, litellm)
  -P, --profile <name>     Profile from config
  -m, --model <model>      Model ID (overrides profile)
  -a, --approval <mode>    Approval mode: ask, auto-edit, auto, bypass
  --auto                   Alias for --approval auto
  -r, --resume <id>        Resume session (or 'last')
  -s, --print <text>       One-shot mode: print response and exit
  --no-stream              Disable streaming
  --list-models            List available models
  --max-turns <n>          Max agent turns (default: 20)
  --lang <lang>            Response language: auto, en, ko
  --json                   Output result as JSON (for scripting)
  -h, --help               Show this help

Examples:
  nim-coder "Explain this codebase"
  nim-coder -p anthropic -m claude-sonnet-4-5 "Fix the bug in main.ts"
  nim-coder --auto -s "What files are in this directory?"
  nim-coder -r last                    # Resume last session
  echo "hello" | nim-coder --json      # Pipe input with JSON output
`);
  process.exit(0);
}

/**
 * Read stdin if not a TTY (pipe mode).
 * Strips UTF-8 BOM if present.
 */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }

  let text = Buffer.concat(chunks).toString('utf-8');
  // Strip UTF-8 BOM
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return text.trim();
}

/**
 * Strip ANSI escape codes from text for non-interactive output.
 */
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function main() {
  // Load config with CLI overrides
  const configOverrides: Record<string, unknown> = {};
  if (flags.provider) configOverrides.activeProfile = flags.provider;
  if (flags.profile) configOverrides.activeProfile = flags.profile;
  if (flags.model) configOverrides.model = flags.model;
  if (flags.approval) configOverrides.approval = flags.approval;
  if (flags.auto) configOverrides.approval = 'auto';
  if (flags['max-turns']) configOverrides.maxTurns = parseInt(flags['max-turns'], 10);
  if (flags.lang) configOverrides.language = flags.lang;

  const config = loadConfig(configOverrides);
  const profile = getActiveProfile(config);

  // Check API key
  const apiKey = getApiKey(profile.provider, config.providers);
  if (!apiKey) {
    console.error(`Error: API key not found for provider "${profile.provider}"`);
    console.error(`Set the environment variable: ${config.providers[profile.provider]?.apiKeyEnv}`);
    process.exit(1);
  }

  // List models mode
  if (flags['list-models']) {
    console.log('Listing models is not yet implemented');
    process.exit(0);
  }

  // Handle session
  let session;
  if (flags.resume) {
    if (flags.resume === 'last') {
      session = loadLastSession();
    } else {
      session = loadSession(flags.resume);
    }
    if (!session) {
      console.error(`Session "${flags.resume}" not found`);
      process.exit(1);
    }
  } else {
    session = createSession(profile.provider, profile.model, process.cwd());
  }

  // Determine prompt: -s flag takes priority, then stdin pipe, then positional args
  let prompt = flags.print || '';
  if (!prompt && !process.stdin.isTTY) {
    const stdinText = await readStdin();
    if (stdinText) prompt = stdinText;
  }
  if (!prompt && positionals.length > 0) {
    prompt = positionals.join(' ');
  }

  // One-shot mode (with -s flag or stdin pipe)
  if (prompt) {
    const agent = new Agent({ config });
    const history = await agent.run(prompt, session.messages);
    session.messages = history;
    saveSession(session);

    // Extract last assistant message
    const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant');
    const textContent = lastAssistant
      ? typeof lastAssistant.content === 'string'
        ? lastAssistant.content
        : lastAssistant.content
            .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
            .map((b) => b.text)
            .join('')
      : '';

    if (flags.json) {
      // JSON output mode
      const output = {
        success: true,
        provider: profile.provider,
        model: profile.model,
        prompt,
        response: textContent,
        turns: history.filter((m) => m.role === 'assistant').length,
      };
      console.log(JSON.stringify(output, null, 2));
    } else {
      // Plain text output — strip ANSI for non-interactive
      const output = process.stdout.isTTY ? textContent : stripAnsi(textContent);
      console.log(maskSecret(output));
    }
    process.exit(0);
  }

  // Interactive TUI mode
  await startTUI(config, session.messages, session);
  process.exit(0);
}

main().catch((error) => {
  console.error('Error:', maskSecret(error.message));
  process.exit(1);
});