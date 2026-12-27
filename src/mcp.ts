// MCP client: stdio transport with environment variable isolation.
// Connects to MCP servers defined in config.mcpServers, namespaces their tools
// as mcp__<server>__<tool>, and applies permission policies.

import { spawn, type ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ToolDefinition, ToolContext } from './types.ts';
import type { NimCoderConfig, McpServerConfig } from './config.ts';

// Sensitive env var patterns to exclude from MCP child processes
const SENSITIVE_ENV_PATTERNS = [
  /API_KEY/i,
  /SECRET/i,
  /TOKEN/i,
  /PASSWORD/i,
  /CREDENTIAL/i,
  /AUTH/i,
];

interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface McpServerConnection {
  name: string;
  client: Client;
  transport: StdioClientTransport;
  process: ChildProcess;
  tools: McpToolInfo[];
}

export class McpManager {
  private connections: Map<string, McpServerConnection> = new Map();
  private config: NimCoderConfig;
  private disposed = false;

  constructor(config: NimCoderConfig) {
    this.config = config;
  }

  /**
   * Filter out sensitive environment variables from process.env.
   * Only vars matching SENSITIVE_ENV_PATTERNS are excluded.
   */
  private getFilteredEnv(): Record<string, string> {
    const filtered: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      const isSensitive = SENSITIVE_ENV_PATTERNS.some((p) => p.test(key));
      if (!isSensitive) {
        filtered[key] = value;
      }
    }
    return filtered;
  }

  /**
   * Connect to a single MCP server via stdio.
   */
  async connectServer(name: string, serverConfig: McpServerConfig): Promise<void> {
    if (serverConfig.enabled === false) return;

    // Determine command — handle Windows npx.cmd
    let command = serverConfig.command;
    if (process.platform === 'win32' && command === 'npx') {
      command = 'npx.cmd';
    }

    // Build environment: filtered base + server-specific overrides
    const env = {
      ...this.getFilteredEnv(),
      ...(serverConfig.env || {}),
    };

    const args = serverConfig.args || [];
    const timeoutMs = serverConfig.timeoutMs || 30000;

    try {
      const transport = new StdioClientTransport({
        command,
        args,
        env,
      });

      const client = new Client(
        { name: 'nim-coder', version: '0.1.0' },
        { capabilities: {} }
      );

      await client.connect(transport);

      // List available tools
      const toolsResponse = await client.listTools();
      const tools: McpToolInfo[] = (toolsResponse.tools || []).map((t) => ({
        name: t.name,
        description: t.description || '',
        inputSchema: (t.inputSchema as Record<string, unknown>) || {},
      }));

      this.connections.set(name, {
        name,
        client,
        transport,
        process: (transport as unknown as { _process?: ChildProcess })._process || null as unknown as ChildProcess,
        tools,
      });
    } catch (error) {
      // Individual server failure — warn but continue
      console.warn(`⚠ MCP server "${name}" failed to connect: ${(error as Error).message}`);
    }
  }

  /**
   * Connect to all configured MCP servers.
   */
  async connectAll(): Promise<void> {
    const servers = this.config.mcpServers || {};
    const promises = Object.entries(servers).map(([name, cfg]) =>
      this.connectServer(name, cfg).catch(() => {
        // Already handled in connectServer
      })
    );
    await Promise.allSettled(promises);
  }

  /**
   * Get all MCP tools as ToolDefinition array, namespaced as mcp__<server>__<tool>.
   */
  getTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];

    for (const [serverName, conn] of this.connections) {
      const serverConfig = this.config.mcpServers?.[serverName];
      if (!serverConfig) continue;

      // Check allow/block lists
      const allowedTools = serverConfig.allow;
      const blockedTools = serverConfig.block;

      for (const tool of conn.tools) {
        const namespacedName = `mcp__${serverName}__${tool.name}`;

        // Apply allow/block filters
        if (blockedTools && blockedTools.includes(tool.name)) continue;
        if (allowedTools && allowedTools.length > 0 && !allowedTools.includes(tool.name)) continue;

        tools.push({
          name: namespacedName,
          description: `[MCP:${serverName}] ${tool.description}`,
          parameters: tool.inputSchema,
          metadata: { readOnly: false, risk: 'high', source: 'mcp' },
          execute: async (args: Record<string, unknown>, _ctx: ToolContext): Promise<string> => {
            try {
              const result = await conn.client.callTool({
                name: tool.name,
                arguments: args,
              });

              // Extract text content from result
              if (result.content && Array.isArray(result.content)) {
                const textParts = result.content
                  .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
                  .map((c) => c.text);
                return textParts.join('\n') || '(no text output)';
              }
              return JSON.stringify(result);
            } catch (error) {
              return `Error calling MCP tool: ${(error as Error).message}`;
            }
          },
        });
      }
    }

    return tools;
  }

  /**
   * Check if a tool name is an MCP tool.
   */
  isMcpTool(toolName: string): boolean {
    return toolName.startsWith('mcp__');
  }

  /**
   * Dispose all connections and clean up child processes.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    for (const [name, conn] of this.connections) {
      try {
        await conn.client.close();
      } catch {
        // Ignore close errors
      }

      // Kill child process if still running
      try {
        if (conn.process && !conn.process.killed) {
          if (process.platform === 'win32') {
            spawn('taskkill', ['/T', '/F', '/PID', conn.process.pid?.toString() || ''], { shell: true });
          } else {
            conn.process.kill('SIGTERM');
          }
        }
      } catch {
        // Ignore kill errors
      }
    }

    this.connections.clear();
  }

  /**
   * Get status of all connections.
   */
  getStatus(): Array<{ name: string; connected: boolean; toolCount: number }> {
    return Array.from(this.connections.values()).map((conn) => ({
      name: conn.name,
      connected: true,
      toolCount: conn.tools.length,
    }));
  }
}