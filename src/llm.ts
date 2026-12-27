import type { ChatRequest, ChatResult, StreamEvent, AgentEvent } from './types.ts';
import { createProvider, type Provider } from './provider/index.ts';
import type { NimCoderConfig } from './config.ts';
// Import adapters to trigger registration
import './provider/openai-compat.ts';
import './provider/anthropic.ts';

export interface LLMOptions {
  config: NimCoderConfig;
  provider: string;
  model: string;
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
}

export class LLMClient {
  private config: NimCoderConfig;
  private provider: Provider;
  private onEvent?: (event: AgentEvent) => void;
  private signal?: AbortSignal;

  constructor(options: LLMOptions) {
    this.config = options.config;
    this.onEvent = options.onEvent;
    this.signal = options.signal;
    this.provider = createProvider(options.provider, options.config.providers, {
      enablePromptCaching: options.config.enablePromptCaching ?? true,
    });
  }

  async chat(req: Omit<ChatRequest, 'model'> & { model?: string }): Promise<ChatResult> {
    return this.withRetry(() =>
      this.provider.chat({
        ...req,
        model: req.model || this.getCurrentModel(),
      })
    );
  }

  async *chatStream(req: Omit<ChatRequest, 'model'> & { model?: string }): AsyncGenerator<StreamEvent> {
    const model = req.model || this.getCurrentModel();

    try {
      const stream = this.provider.chatStream({
        ...req,
        model,
      });

      for await (const event of stream) {
        if (this.signal?.aborted) {
          yield { type: 'error', error: new Error('Aborted') };
          return;
        }
        yield event;
      }
    } catch (error) {
      yield { type: 'error', error: error as Error };
    }
  }

  async listModels(): Promise<string[]> {
    return this.provider.listModels();
  }

  private getCurrentModel(): string {
    return this.config.model || this.config.profiles[this.config.activeProfile]?.model || '';
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    const maxAttempts = 3;
    const baseDelay = 1000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        const err = error as Error & { status?: number };

        // Check if we should retry
        const shouldRetry =
          err.status === 429 || // Rate limit
          (err.status !== undefined && err.status >= 500) || // Server error
          err.message.includes('timeout') ||
          err.message.includes('network');

        if (!shouldRetry || attempt === maxAttempts) {
          throw error;
        }

        const delayMs = baseDelay * Math.pow(2, attempt - 1);
        this.onEvent?.({
          type: 'retry',
          attempt,
          maxAttempts,
          delayMs,
        });

        await this.sleep(delayMs);
      }
    }

    throw new Error('Max retries exceeded');
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}