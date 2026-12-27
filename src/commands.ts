// Slash command registry and handlers.

import type { InternalMessage, AgentEvent } from './types.ts';
import type { NimCoderConfig } from './config.ts';
import { getActiveProfile, getApiKey } from './config.ts';
import { buildFileTree, estimateTokens } from './context.ts';
import { UndoManager } from './undo.ts';
import { copyToClipboard, extractLastCodeBlock } from './clipboard.ts';
import { SubagentPool } from './subagent.ts';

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

export async function executeCommand(
  input: string,
  ctx: CommandContext
): Promise<CommandResult | null> {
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
  const codeBlock = extractLastCodeBlock(lastAssistant.content);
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