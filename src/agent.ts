import type { InternalMessage, ToolCall, AgentEvent, ToolContext, ApprovalRequest, RuntimeState } from './types.ts';
import { LLMClient } from './llm.ts';
import { createToolRegistry } from './tools/index.ts';
import { createLoopGuard, checkLoop } from './loop-guard.ts';
import { buildSystemPrompt } from './prompts.ts';
import { SubagentPool } from './subagent.ts';
import { evaluatePermission, extractPatternKey } from './permissions.ts';
import { runPostEditHooks, type HookContext } from './hooks.ts';
import type { NimCoderConfig } from './config.ts';

export interface RunOptions {
  requestApproval?: (req: ApprovalRequest) => Promise<boolean>;
  undo?: import('./undo.ts').UndoManager;
  currentProvider?: string;
  currentModel?: string;
  runtimeState?: RuntimeState;
  sessionAutoApproved?: Set<string>;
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

    // Get tool metadata
    const toolDef = this.tools.get(toolCall.name);
    const metadata = toolDef?.metadata || { readOnly: false, risk: 'high' as const, source: 'builtin' as const };

    // Build runtime state
    const runtimeState: RuntimeState = runOptions.runtimeState || {
      approvalMode: this.config.approval,
      planMode: false,
    };

    // Evaluate permission using the unified policy layer
    const sessionAutoApproved = runOptions.sessionAutoApproved || new Set<string>();
    const permission = evaluatePermission(
      toolCall.name,
      args,
      metadata,
      runtimeState,
      this.config,
      sessionAutoApproved,
      process.cwd()
    );

    // If blocked, return error immediately
    if (permission === 'block') {
      const reason = runtimeState.planMode && !metadata.readOnly
        ? 'Blocked by plan mode (write tools disabled)'
        : 'Blocked by permission policy';
      this.onEvent?.({
        type: 'toolEnd',
        name: toolCall.name,
        result: `Error: ${reason}`,
        isError: true,
      });
      return {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: `Error: ${reason}`,
      };
    }

    // If ask, request approval
    let approved = true;
    if (permission === 'ask' && runOptions.requestApproval) {
      approved = await runOptions.requestApproval({
        tool: toolCall.name,
        args,
        preview: `${toolCall.name}: ${JSON.stringify(args).slice(0, 200)}`,
      });

      // If approved with 'a' (session), add to sessionAutoApproved
      // The TUI handles this — we just get true/false here
    }

    if (!approved) {
      this.onEvent?.({
        type: 'toolEnd',
        name: toolCall.name,
        result: 'User declined',
        isError: true,
      });
      return {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: 'User declined to run this tool',
      };
    }

    const ctx: ToolContext = {
      cwd: process.cwd(),
      runtimeState,
      onEvent: this.onEvent,
      requestApproval: runOptions.requestApproval,
      signal: this.signal,
      subagentPool: this.subagentPool,
      undo: runOptions.undo,
      currentProvider: runOptions.currentProvider || this.config.profiles[this.config.activeProfile]?.provider || 'nim',
      currentModel: runOptions.currentModel || this.config.model || this.config.profiles[this.config.activeProfile]?.model || '',
    };

    try {
      // Check for loops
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

      // Run post-edit hooks after successful write_file/edit_file
      // Skip if in plan mode or readOnly sub-agent context
      if (
        !result.startsWith('Error:') &&
        (toolCall.name === 'write_file' || toolCall.name === 'edit_file') &&
        !runtimeState.planMode &&
        this.config.hooks?.postEdit?.length
      ) {
        const hookCtx: HookContext = {
          cwd: process.cwd(),
          config: this.config.hooks,
          trustLocalHooks: this.config.hooks?.trustLocalHooks ?? false,
          onEvent: (event) => {
            if (event.type === 'hookStart') {
              this.onEvent?.({
                type: 'text',
                text: `\n[Hook] Running: ${event.command}\n`,
              });
            } else if (event.type === 'hookEnd') {
              this.onEvent?.({
                type: 'text',
                text: `[Hook] ${event.command}: ${event.result.success ? 'OK' : 'FAILED'}\n`,
              });
            }
          },
        };

        const hookResults = await runPostEditHooks(hookCtx);
        const failedHooks = hookResults.filter((r) => !r.success);
        if (failedHooks.length > 0) {
          this.onEvent?.({
            type: 'text',
            text: `\n⚠ Post-edit hooks failed: ${failedHooks.map((r) => r.output.slice(0, 100)).join('; ')}\n`,
          });
        }
      }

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