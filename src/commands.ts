// Slash command registry and handlers.

import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { InternalMessage, AgentEvent } from './types.ts';
import type { NimCoderConfig } from './config.ts';
import { getActiveProfile, getApiKey } from './config.ts';
import { buildFileTree, estimateTokens } from './context.ts';
import { UndoManager } from './undo.ts';
import { copyToClipboard, extractLastCodeBlock } from './clipboard.ts';
import { SubagentPool } from './subagent.ts';
import { maskSecret } from './mask.ts';

export interface CommandContext {
  config: NimCoderConfig;
  history: InternalMessage[];
  undoManager: UndoManager;
  subagentPool: SubagentPool;
  currentProvider: string;
  currentModel: string;
  onEvent?: (event: AgentEvent) => void;
  exit: () => void;
}

export interface CommandResult {
  output: string;
  shouldExit?: boolean;
}

const commands: Map<string, (args: string, ctx: CommandContext) => Promise<CommandResult>> = new Map();

export function registerCommand(
  name: string,
  handler: (args: string, ctx: CommandContext) => Promise<CommandResult>
): void {
  commands.set(name, handler);
}

let customCommandsLoaded = false;

export async function executeCommand(
  input: string,
  ctx: CommandContext
): Promise<CommandResult | null> {
  // Load custom commands on first call
  if (!customCommandsLoaded) {
    customCommandsLoaded = true;
    loadAndRegisterCustomCommands();
  }

  if (!input.startsWith('/')) return null;

  const parts = input.slice(1).split(/\s+/);
  const name = parts[0].toLowerCase();
  const args = parts.slice(1).join(' ');

  const handler = commands.get(name);
  if (!handler) {
    return { output: `Unknown command: /${name}. Try /help.` };
  }

  return handler(args, ctx);
}

function loadAndRegisterCustomCommands(): void {
  const customCmds = loadCustomCommands();
  for (const cmd of customCmds) {
    if (commands.has(cmd.name)) continue; // Don't override built-in
    registerCommand(cmd.name, async (args, _ctx) => {
      const expanded = cmd.template.replace(/\$ARGUMENTS/g, args);
      return { output: expanded };
    });
  }
}

export function listCommands(): string[] {
  return Array.from(commands.keys()).sort();
}

// --- Built-in commands ---

registerCommand('help', async (_args, _ctx) => {
  const cmdList = listCommands().map((c) => `  /${c}`).join('\n');
  return {
    output: `Available commands:\n${cmdList}\n\nPrefixes:\n  @path  — attach file content\n  !cmd   — run shell command directly`,
  };
});

registerCommand('clear', async (_args, ctx) => {
  ctx.history = [];
  return { output: 'Conversation history cleared.' };
});

registerCommand('quit', async (_args, ctx) => {
  ctx.exit();
  return { output: 'Goodbye!', shouldExit: true };
});

registerCommand('model', async (args, ctx) => {
  if (!args) {
    return { output: `Current model: ${ctx.currentModel} (${ctx.currentProvider})` };
  }
  ctx.currentModel = args;
  return { output: `Model set to: ${args}` };
});

registerCommand('provider', async (args, ctx) => {
  if (!args) {
    const providers = Object.keys(ctx.config.providers).join(', ');
    return { output: `Current provider: ${ctx.currentProvider}. Available: ${providers}` };
  }
  if (!ctx.config.providers[args]) {
    return { output: `Unknown provider: ${args}` };
  }
  ctx.currentProvider = args;
  return { output: `Provider set to: ${args}` };
});

registerCommand('plan', async (_args, ctx) => {
  // Toggle plan mode — for now just report
  ctx.onEvent?.({ type: 'planModeToggle', enabled: true });
  return { output: 'Plan mode enabled. Tools are restricted to read-only operations.' };
});

registerCommand('btw', async (args, ctx) => {
  if (!args) {
    return { output: 'Usage: /btw <question>' };
  }
  // Side question — answered separately, not added to history
  // For now, just acknowledge; the TUI will handle the actual LLM call
  return { output: `[btw] ${args} — (side channel, not added to history)` };
});

registerCommand('copy', async (_args, ctx) => {
  const lastAssistant = [...ctx.history].reverse().find((m) => m.role === 'assistant' && m.content);
  if (!lastAssistant) {
    return { output: 'No previous response to copy.' };
  }
  const textContent = typeof lastAssistant.content === 'string'
    ? lastAssistant.content
    : lastAssistant.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('');
  const codeBlock = extractLastCodeBlock(textContent);
  const ok = await copyToClipboard(codeBlock);
  return {
    output: ok
      ? `Copied ${codeBlock.length} chars to clipboard.`
      : 'Failed to copy to clipboard.',
  };
});

registerCommand('undo', async (_args, ctx) => {
  const result = await ctx.undoManager.undo();
  if (!result) {
    return { output: 'Nothing to undo.' };
  }
  return { output: `Undid change to: ${result.path}` };
});

registerCommand('diff', async (_args, ctx) => {
  const paths = ctx.undoManager.listPaths();
  if (paths.length === 0) {
    return { output: 'No files modified in this session.' };
  }
  return { output: `Files modified this session:\n${paths.map((p) => `  ${p}`).join('\n')}` };
});

registerCommand('context', async (_args, ctx) => {
  const tree = buildFileTree({ cwd: process.cwd() });
  const turnCount = ctx.history.filter((m) => m.role === 'user').length;
  const totalChars = ctx.history.reduce((sum, m) => sum + m.content.length, 0);
  const estTokens = estimateTokens(tree) + estimateTokens(ctx.history.map((m) => m.content).join(''));

  return {
    output: `Context:\n${tree}\n\nTurns: ${turnCount}\nEstimated tokens: ~${estTokens}`,
  };
});

registerCommand('doctor', async (_args, ctx) => {
  const lines: string[] = ['Diagnostics:'];

  // Check API keys
  for (const [name, provider] of Object.entries(ctx.config.providers)) {
    const key = getApiKey(name, ctx.config.providers);
    const status = key ? '✓' : '✗';
    lines.push(`  ${status} ${name}: ${key ? 'key set' : `missing (${provider.apiKeyEnv})`}`);
  }

  // Active profile
  try {
    const profile = getActiveProfile(ctx.config);
    lines.push(`  Active profile: ${ctx.config.activeProfile} → ${profile.provider}/${profile.model}`);
  } catch (e) {
    lines.push(`  ✗ Active profile error: ${(e as Error).message}`);
  }

  // Undo stack
  lines.push(`  Undo steps available: ${ctx.undoManager.size()}`);

  return { output: lines.join('\n') };
});

registerCommand('agents', async (args, ctx) => {
  if (!args || args === 'reset') {
    // Show or reset agent model mappings
    const mappings = Object.entries(ctx.config.agentModels);
    if (mappings.length === 0) {
      return { output: 'No agent model mappings configured. Use /agents <role> <provider> <model> to set one.' };
    }
    if (args === 'reset') {
      ctx.config.agentModels = {};
      return { output: 'Agent model mappings reset.' };
    }
    const list = mappings.map(([role, m]) => `  ${role} → ${m.provider}/${m.model}`).join('\n');
    return { output: `Agent model mappings:\n${list}` };
  }

  // /agents <role> <provider> <model>
  const parts = args.split(/\s+/);
  if (parts.length < 3) {
    return { output: 'Usage: /agents <role> <provider> <model>\n       /agents reset' };
  }
  const [role, provider, model] = parts;
  ctx.config.agentModels[role] = { provider, model };
  return { output: `Set ${role} → ${provider}/${model}` };
});

// --- /init: Generate NIM.md draft ---
registerCommand('init', async (_args, _ctx) => {
  const cwd = process.cwd();
  const nimPath = join(cwd, 'NIM.md');

  // Analyze project structure
  const tree = buildFileTree({ cwd, maxDepth: 2, maxFiles: 50 });

  // Detect stack from package.json or other markers
  let stack = 'Unknown';
  let buildCmd = '';
  const pkgPath = join(cwd, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
      stack = `Node.js (${pkg.name || 'unnamed'})`;
      buildCmd = pkg.scripts?.build ? `npm run build` : '';
      if (pkg.scripts?.test) buildCmd += buildCmd ? ' && ' : '';
      if (pkg.scripts?.test) buildCmd += `npm test`;
    } catch {}
  } else if (existsSync(join(cwd, 'Cargo.toml'))) {
    stack = 'Rust';
    buildCmd = 'cargo build';
  } else if (existsSync(join(cwd, 'go.mod'))) {
    stack = 'Go';
    buildCmd = 'go build';
  } else if (existsSync(join(cwd, 'pyproject.toml')) || existsSync(join(cwd, 'requirements.txt'))) {
    stack = 'Python';
    buildCmd = 'pip install -e .';
  }

  const draft = `# Project Instructions (NIM.md)

## Stack
${stack}

## Structure
${tree}

## Build Commands
${buildCmd || '(not detected)'}

## Notes
- Generated by /init on ${new Date().toISOString().slice(0, 10)}
- Edit this file to add project-specific instructions for the AI agent.
`;

  if (existsSync(nimPath)) {
    // File exists — offer overwrite/merge/cancel
    return {
      output: `NIM.md already exists at ${nimPath}.\nUse /init force to overwrite, or edit manually.\n\nDraft preview:\n${draft.slice(0, 500)}...`,
    };
  }

  writeFileSync(nimPath, draft, 'utf-8');
  return { output: `Created NIM.md at ${nimPath}\n\n${draft.slice(0, 300)}...` };
});

// --- /models: List and search available models ---
registerCommand('models', async (args, ctx) => {
  // Try to list models from the current provider
  const providerName = ctx.currentProvider;
  const providerConfig = ctx.config.providers[providerName];

  if (!providerConfig) {
    return { output: `Unknown provider: ${providerName}` };
  }

  // For OpenAI-compatible providers, try /v1/models
  if (providerConfig.baseURL) {
    try {
      const response = await fetch(`${providerConfig.baseURL}/models`, {
        headers: {
          Authorization: `Bearer ${getApiKey(providerName, ctx.config.providers) || ''}`,
        },
        signal: AbortSignal.timeout(5000),
      });

      if (response.ok) {
        const data = await response.json() as { data?: Array<{ id: string }> };
        const models = data.data?.map((m) => m.id) || [];

        if (args) {
          // Search/filter
          const filtered = models.filter((m) => m.toLowerCase().includes(args.toLowerCase()));
          if (filtered.length === 0) {
            return { output: `No models matching "${args}" found.` };
          }
          return { output: `Models matching "${args}":\n${filtered.slice(0, 20).map((m) => `  ${m}`).join('\n')}` };
        }

        return { output: `Available models (${models.length}):\n${models.slice(0, 30).map((m) => `  ${m}`).join('\n')}${models.length > 30 ? '\n  ... (use /models <query> to search)' : ''}` };
      }
    } catch {
      // Fall through to profile list
    }
  }

  // Fallback: show configured profiles
  const profiles = Object.entries(ctx.config.profiles)
    .map(([name, p]) => `  ${name}: ${p.provider}/${p.model}`)
    .join('\n');
  return { output: `Configured profiles:\n${profiles}\n\n(Use /models <query> to search if provider supports it)` };
});

// --- Custom slash commands from .nim-coder/commands/*.md ---
interface CustomCommand {
  name: string;
  description: string;
  model?: string;
  template: string;
}

function loadCustomCommands(): CustomCommand[] {
  const commands: CustomCommand[] = [];
  const dirs = [
    join(process.cwd(), '.nim-coder', 'commands'),
    join(homedir(), '.nim-coder', 'commands'),
  ];

  for (const dir of dirs) {
    if (!existsSync(dir)) continue;

    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
      for (const file of files) {
        // Path traversal protection
        if (file.includes('..') || file.startsWith('/')) continue;

        const filePath = join(dir, file);
        try {
          const content = readFileSync(filePath, 'utf-8');
          const cmdName = file.replace(/\.md$/, '');

          // Parse frontmatter (simple YAML-like)
          let description = '';
          let model: string | undefined;
          let template = content;

          const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
          if (fmMatch) {
            const [, fm, body] = fmMatch;
            template = body;
            for (const line of fm.split('\n')) {
              const [key, ...val] = line.split(':');
              const value = val.join(':').trim();
              if (key.trim() === 'description') description = value;
              if (key.trim() === 'model') model = value;
            }
          }

          commands.push({ name: cmdName, description, model, template });
        } catch {
          // Skip unreadable files
        }
      }
    } catch {
      // Skip unreadable directories
    }
  }

  return commands;
}


