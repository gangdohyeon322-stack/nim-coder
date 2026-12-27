import type { ToolDefinition } from '../types.ts';

export const thinkTool: ToolDefinition = {
  name: 'think',
  description: 'Use this tool to plan or think through a problem before taking action. This does not execute anything — it just lets you organize your thoughts.',
  parameters: {
    type: 'object',
    properties: {
      thought: {
        type: 'string',
        description: 'Your reasoning or plan',
      },
    },
    required: ['thought'],
  },
  safe: true,

  async execute(args: Record<string, unknown>): Promise<string> {
    const thought = args.thought as string;
    if (!thought) {
      return 'Error: thought is required';
    }
    return `Thought recorded: ${thought}`;
  },
};