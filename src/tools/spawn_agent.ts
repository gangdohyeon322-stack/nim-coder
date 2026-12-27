// spawn_agent tool: runs a sub-agent with independent history and model routing.

import type { ToolDefinition } from '../types.ts';
import { SubagentPool, type SpawnAgentInput } from '../subagent.ts';

// Pool is injected via context; this is a placeholder tool definition.
// The actual pool is created in agent.ts and passed through ToolContext.
export const spawnAgentTool: ToolDefinition = {
  name: 'spawn_agent',
  description:
    'Spawn a sub-agent to handle a task independently. The sub-agent runs with its own history and returns only a final summary. Use for parallel exploration, code review, or complex multi-step work.',
  parameters: {
    type: 'object',
    properties: {
      task: {
        type: 'string',
        description: 'The task for the sub-agent to complete',
      },
      role: {
        type: 'string',
        enum: ['explore', 'coder', 'reviewer'],
        description: 'Role hint for the sub-agent (affects system prompt and model routing)',
      },
      readOnly: {
        type: 'boolean',
        description: 'If true (default), the sub-agent cannot modify files',
      },
      provider: {
        type: 'string',
        description: 'Override provider (e.g., "anthropic", "nim")',
      },
      model: {
        type: 'string',
        description: 'Override model ID',
      },
    },
    required: ['task'],
  },
  metadata: { readOnly: false, risk: 'high', source: 'builtin' },

  async execute(args: Record<string, unknown>, ctx): Promise<string> {
    const input: SpawnAgentInput = {
      task: args.task as string,
      role: args.role as SpawnAgentInput['role'],
      readOnly: args.readOnly as boolean | undefined,
      provider: args.provider as string | undefined,
      model: args.model as string | undefined,
    };

    if (!input.task) {
      return 'Error: task is required';
    }

    // The pool is attached to the context by agent.ts
    const pool = (ctx as unknown as { subagentPool?: SubagentPool }).subagentPool;
    if (!pool) {
      return 'Error: sub-agent pool not available';
    }

    const result = await pool.spawn(
      input,
      // These come from the agent's current config
      (ctx as unknown as { currentProvider?: string }).currentProvider || 'nim',
      (ctx as unknown as { currentModel?: string }).currentModel || '',
      ctx.onEvent,
      ctx.signal
    );

    return result.summary;
  },
};