import type { InternalMessage, ToolCall, AgentEvent, ToolContext, ApprovalRequest } from './types.ts';
import { LLMClient } from './llm.ts';
import { createToolRegistry } from './tools/index.ts';
import { createLoopGuard, checkLoop } from './loop-guard.ts';
import { buildSystemPrompt } from './prompts.ts';
import { SubagentPool } from './subagent.ts';
import type { NimCoderConfig } from './config.ts';

export interface RunOptions {
  requestApproval?: (req: ApprovalRequest) => Promise<boolean>;
  needsApproval?: (toolName: string, args: Record<string, unknown>) => boolean;
  undo?: import('./undo.ts').UndoManager;
  currentProvider?: string;
  currentModel?: string;
}

export interface AgentOptions {
  config: NimCoderConfig;
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  maxTurns?: number;
  subagentPool?: SubagentPool;
}

export class Agent {
  private config: NimCoderConfig;
  private llm: LLMClient;
  private tools = createToolRegistry();
  private loopGuard = createLoopGuard();
  private onEvent?: (event: AgentEvent) => void;
  private signal?: AbortSignal;
  private maxTurns: number;
  private subagentPool?: SubagentPool;

  constructor(options: AgentOptions) {
    this.config = options.config;
    this.onEvent = options.onEvent;
    this.signal = options.signal;
    this.maxTurns = options.maxTurns || options.config.maxTurns;
    this.subagentPool = options.subagentPool;

    this.llm = new LLMClient({
      config: options.config,
      provider: options.config.profiles[options.config.activeProfile]?.provider || 'nim',
      model: options.config.model || '',
      onEvent: options.onEvent,
      signal: options.signal,
    });
  }

  async run(userMessage: string, existingHistory: InternalMessage[] = [], runOptions: RunOptions = {}): Promise<InternalMessage[]> {
    const history: InternalMessage[] = [...existingHistory];
    const systemPrompt = buildSystemPrompt(this.config, process.cwd());

    // Add system prompt and user message
    history.push({ role: 'system', content: systemPrompt });
    history.push({ role: 'user', content: userMessage });

    let turnCount = 0;

    while (turnCount < this.maxTurns) {
      if (this.signal?.aborted) {
        this.onEvent?.({ type: 'error', error: new Error('Aborted') });
        break;
      }

      turnCount++;

      // Get LLM response
      const result = await this.llm.chat({
        messages: history,
        tools: this.tools.getAll(),
        stream: false,
      });

      const assistantMessage = result.message;
      history.push(assistantMessage);

      // If no tool calls, we're done
      if (!assistantMessage.toolCalls || assistantMessage.toolCalls.length === 0) {
        this.onEvent?.({ type: 'done' });
        break;
      }

      // Execute tool calls
      for (const toolCall of assistantMessage.toolCalls) {
        if (this.signal?.aborted) {
          this.onEvent?.({ type: 'error', error: new Error('Aborted') });
          return history;
        }

        const toolResult = await this.executeToolCall(toolCall, runOptions);
        history.push(toolResult);
      }
    }

    if (turnCount >= this.maxTurns) {
      this.onEvent?.({
        type: 'error',
        error: new Error(`Max turns (${this.maxTurns}) reached`),
      });
    }

    return history;
  }

  private async executeToolCall(toolCall: ToolCall, runOptions: RunOptions = {}): Promise<InternalMessage> {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(toolCall.argsJson || '{}');
    } catch {
      // JSON parse failure — return error as tool result for self-correction
      this.onEvent?.({
        type: 'toolEnd',
        name: toolCall.name,
        result: 'Error: invalid JSON arguments',
        isError: true,
      });
      return {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: `Error: Failed to parse tool arguments as JSON. Raw: ${toolCall.argsJson?.slice(0, 200)}`,
      };
    }

    this.onEvent?.({
      type: 'toolStart',
      name: toolCall.name,
      args,
    });

    // Determine if this tool call needs approval
    const shouldApprove = runOptions.needsApproval
      ? runOptions.needsApproval(toolCall.name, args)
      : this.config.approval !== 'auto';

    const ctx: ToolContext = {
      cwd: process.cwd(),
      approvalMode: this.config.approval,
      onEvent: this.onEvent,
      requestApproval: shouldApprove && runOptions.requestApproval
        ? runOptions.requestApproval
        : async () => true,
      signal: this.signal,
      subagentPool: this.subagentPool,
      undo: runOptions.undo,
      currentProvider: runOptions.currentProvider || this.config.profiles[this.config.activeProfile]?.provider || 'nim',
      currentModel: runOptions.currentModel || this.config.model || this.config.profiles[this.config.activeProfile]?.model || '',
    };

    try {
      // Check for loops (args already parsed above)
      const loopCheck = checkLoop(this.loopGuard, toolCall.name, args, null);
      if (loopCheck.shouldStop) {
        this.onEvent?.({
          type: 'error',
          error: new Error(loopCheck.reason || 'Loop detected'),
        });
        return {
          role: 'tool',
          toolCallId: toolCall.id,
          name: toolCall.name,
          content: `Error: ${loopCheck.reason}`,
        };
      }

      const result = await this.tools.execute(toolCall.name, args, ctx);

      this.onEvent?.({
        type: 'toolEnd',
        name: toolCall.name,
        result,
        isError: result.startsWith('Error:'),
      });

      return {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: result,
      };
    } catch (error) {
      const errorMsg = (error as Error).message;

      this.onEvent?.({
        type: 'toolEnd',
        name: toolCall.name,
        result: errorMsg,
        isError: true,
      });

      return {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: `Error: ${errorMsg}`,
      };
    }
  }
}