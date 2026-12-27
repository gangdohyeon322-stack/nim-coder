import type { ToolDefinition, ToolContext } from '../types.ts';
import { readFileTool } from './read_file.ts';
import { writeFileTool } from './write_file.ts';
import { listFilesTool } from './list_files.ts';
import { grepTool } from './grep.ts';
import { runCommandTool } from './run_command.ts';
import { thinkTool } from './think.ts';
import { spawnAgentTool } from './spawn_agent.ts';
import { editFileTool } from './edit_file.ts';
import { webFetchTool } from './web_fetch.ts';

export interface ToolRegistry {
  tools: Map<string, ToolDefinition>;
  getAll(): ToolDefinition[];
  get(name: string): ToolDefinition | undefined;
  execute(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  getDefinitions(names?: string[]): ToolDefinition[];
}

export function createToolRegistry(): ToolRegistry {
  const tools = new Map<string, ToolDefinition>();

  // Register all tools
  const allTools = [readFileTool, writeFileTool, editFileTool, listFilesTool, grepTool, runCommandTool, thinkTool, spawnAgentTool, webFetchTool];
  for (const tool of allTools) {
    tools.set(tool.name, tool);
  }

  return {
    tools,

    getAll() {
      return Array.from(tools.values());
    },

    get(name: string) {
      return tools.get(name);
    },

    async execute(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
      const tool = tools.get(name);
      if (!tool) {
        throw new Error(`Tool "${name}" not found`);
      }
      return tool.execute(args, ctx);
    },

    getDefinitions(names?: string[]): ToolDefinition[] {
      const list = names ? names.map((n) => tools.get(n)).filter(Boolean) : Array.from(tools.values());
      return list as ToolDefinition[];
    },
  };
}

// Re-export individual tools
export { readFileTool, writeFileTool, editFileTool, listFilesTool, grepTool, runCommandTool, thinkTool, spawnAgentTool, webFetchTool };