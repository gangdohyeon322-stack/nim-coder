#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadConfig, getActiveProfile, getApiKey } from './config.ts';
import { Agent } from './agent.ts';
import { createSession, saveSession, loadSession, loadLastSession } from './session.ts';
import { startTUI } from './tui/app.tsx';
import type { InternalMessage } from './types.ts';

const { values: flags } = parseArgs({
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
  -a, --approval <mode>    Approval mode: safe, all, auto
  --auto                   Auto-approve all actions
  -r, --resume <id>        Resume session (or 'last')
  -s, --print <text>       One-shot mode: print response and exit
  --no-stream              Disable streaming
  --list-models            List available models
  --max-turns <n>          Max agent turns (default: 20)
  --lang <lang>            Response language: auto, en, ko
  -h, --help               Show this help

Examples:
  nim-coder "Explain this codebase"
  nim-coder -p anthropic -m claude-sonnet-4-5 "Fix the bug in main.ts"
  nim-coder --auto -s "What files are in this directory?"
  nim-coder -r last                    # Resume last session
`);
  process.exit(0);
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

  // One-shot mode
  if (flags.print) {
    const agent = new Agent({ config });
    const history = await agent.run(flags.print, session.messages);
    session.messages = history;
    saveSession(session);

    // Print last assistant message
    const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant');
    if (lastAssistant) {
      console.log(lastAssistant.content);
    }
    process.exit(0);
  }

  // Interactive TUI mode
  await startTUI(config, session.messages, session);
  process.exit(0);
}

main().catch((error) => {
  console.error('Error:', error.message);
  process.exit(1);
});