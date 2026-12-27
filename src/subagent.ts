// Lightweight sub-agent support: spawn_agent tool with role-based model routing,
// dual concurrency limits (global + per-provider), and fallback control.

import type { InternalMessage, AgentEvent } from './types.ts';
import { Agent } from './agent.ts';
import type { NimCoderConfig, AgentModelConfig } from './config.ts';

export interface SpawnAgentInput {
  task: string;
  role?: 'explore' | 'coder' | 'reviewer';
  readOnly?: boolean;
  provider?: string;
  model?: string;
}

export interface SpawnAgentResult {
  summary: string;
  status: 'done' | 'error';
}

/** Simple counting semaphore with a max concurrency. */
export class Semaphore {
  private current = 0;
  private queue: Array<() => void> = [];

  constructor(private max: number) {}

  async acquire(): Promise<void> {
    if (this.current < this.max) {
      this.current++;
      return;
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.current++;
        resolve();
      });
    });
  }

  release(): void {
    this.current--;
    const next = this.queue.shift();
    if (next) next();
  }

  get active(): number {
    return this.current;
  }
}

/** Resolve which model/provider a sub-agent should use, following the 3-level priority. */
export function resolveSubagentModel(
  input: SpawnAgentInput,
  config: NimCoderConfig,
  mainProvider: string,
  mainModel: string
): { provider: string; model: string } {
  // Priority 1: explicit args
  if (input.provider && input.model) {
    return { provider: input.provider, model: input.model };
  }

  // Priority 2: agentModels[role] mapping
  if (input.role && config.agentModels[input.role]) {
    const mapped = config.agentModels[input.role];
    return {
      provider: input.provider || mapped.provider,
      model: input.model || mapped.model,
    };
  }

  // Priority 3: current main model
  return { provider: input.provider || mainProvider, model: input.model || mainModel };
}

/** Global + per-provider semaphores shared across all sub-agents in a session. */
export class SubagentPool {
  private globalSem: Semaphore;
  private providerSems: Map<string, Semaphore> = new Map();
  private config: NimCoderConfig;

  constructor(config: NimCoderConfig) {
    this.config = config;
    this.globalSem = new Semaphore(config.maxSubagents);
  }

  private getProviderSem(provider: string): Semaphore {
    if (!this.providerSems.has(provider)) {
      const limit = this.config.providerConcurrency[provider] ?? 2;
      this.providerSems.set(provider, new Semaphore(limit));
    }
    return this.providerSems.get(provider)!;
  }

  /**
   * Run a sub-agent task. Acquires both global and provider semaphores,
   * runs the agent loop with an independent history, and returns only the
   * final summary text.
   */
  async spawn(
    input: SpawnAgentInput,
    mainProvider: string,
    mainModel: string,
    onEvent?: (event: AgentEvent) => void,
    signal?: AbortSignal
  ): Promise<SpawnAgentResult> {
    const { provider, model } = resolveSubagentModel(input, this.config, mainProvider, mainModel);
    const role = input.role || 'explore';
    const readOnly = input.readOnly !== false; // default true

    // Acquire semaphores (global first, then provider)
    await this.globalSem.acquire();
    const providerSem = this.getProviderSem(provider);
    await providerSem.acquire();

    const agentId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    try {
      onEvent?.({ type: 'subagentStart', id: agentId, role, provider, model });

      // Build sub-agent config with role-specific instructions
      const subConfig: NimCoderConfig = {
        ...this.config,
        // Use the resolved provider/model for this sub-agent
        activeProfile: this.config.activeProfile,
        model,
      };

      // Create independent agent with role instructions
      const agent = new Agent({
        config: subConfig,
        onEvent,
        signal,
        maxTurns: 10, // sub-agents get fewer turns
      });

      // Role-specific system prompt suffix
      const roleInstructions = getRoleInstructions(role);
      const taskPrompt = readOnly
        ? `${roleInstructions}\n\nTask: ${input.task}\n\nIMPORTANT: You are in READ-ONLY mode. Do NOT modify any files. Only read and analyze.`
        : `${roleInstructions}\n\nTask: ${input.task}`;

      // Run with independent history
      const history = await agent.run(taskPrompt, []);

      // Extract final assistant message as summary
      const finalMessage = [...history].reverse().find((m) => m.role === 'assistant' && m.content);
      const summary = finalMessage
        ? (typeof finalMessage.content === 'string'
            ? finalMessage.content
            : finalMessage.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join(''))
        : '(no summary produced)';

      onEvent?.({ type: 'subagentEnd', id: agentId, status: 'done' });
      return { summary, status: 'done' };
    } catch (error) {
      const errorMsg = (error as Error).message;

      // Fallback: try main model if configured
      if (this.config.agentModelsFallback === 'main' && (provider !== mainProvider || model !== mainModel)) {
        onEvent?.({ type: 'modelFallback', from: `${provider}/${model}`, to: `${mainProvider}/${mainModel}` });

        try {
          const fallbackAgent = new Agent({
            config: { ...this.config, model: mainModel },
            onEvent,
            signal,
            maxTurns: 10,
          });
          const history = await fallbackAgent.run(input.task, []);
          const finalMessage = [...history].reverse().find((m) => m.role === 'assistant' && m.content);
          const summary = finalMessage
            ? (typeof finalMessage.content === 'string'
                ? finalMessage.content
                : finalMessage.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join(''))
            : '(no summary produced)';

          onEvent?.({ type: 'subagentEnd', id: agentId, status: 'done' });
          return {
            summary: `[Fallback: sub-agent failed → used main model]\n${summary}`,
            status: 'done',
          };
        } catch {
          // Fallback also failed
        }
      }

      onEvent?.({ type: 'subagentEnd', id: agentId, status: 'error' });
      return {
        summary: `Sub-agent error: ${errorMsg}`,
        status: 'error',
      };
    } finally {
      providerSem.release();
      this.globalSem.release();
    }
  }
}

function getRoleInstructions(role: string): string {
  switch (role) {
    case 'explore':
      return 'You are an exploration agent. Read files, list directories, and gather information. Do not modify anything.';
    case 'coder':
      return 'You are a coding agent. You can read and write files, run commands. Focus on implementing the requested changes.';
    case 'reviewer':
      return 'You are a code review agent. Analyze code for bugs, style issues, and improvements. Provide detailed feedback.';
    default:
      return '';
  }
}