import type { ChatRequest, ChatResult, StreamEvent, ToolDefinition } from '../types.ts';
import { getApiKey, type ProviderConfig } from '../config.ts';

export interface Provider {
  name: string;
  supportsTools: boolean;
  chat(req: ChatRequest): Promise<ChatResult>;
  chatStream(req: ChatRequest): AsyncGenerator<StreamEvent>;
  listModels(): Promise<string[]>;
}

export interface ProviderFactory {
  (config: ProviderConfig, apiKey: string, options?: { enablePromptCaching?: boolean }): Provider;
}

const factories: Record<string, ProviderFactory> = {};

export function registerProvider(name: string, factory: ProviderFactory): void {
  factories[name] = factory;
}

export function createProvider(
  name: string,
  providers: Record<string, ProviderConfig>,
  options?: { enablePromptCaching?: boolean }
): Provider {
  const factory = factories[name];
  if (!factory) {
    throw new Error(`Provider "${name}" not registered`);
  }

  const config = providers[name];
  if (!config) {
    throw new Error(`Provider "${name}" not configured`);
  }

  const apiKey = getApiKey(name, providers);
  if (!apiKey) {
    throw new Error(`API key not found for provider "${name}" (env: ${config.apiKeyEnv})`);
  }

  return factory(config, apiKey, options);
}

// Note: Adapters register themselves via registerProvider() when imported.
// Import them from the entry point (e.g., index.ts) to ensure registration.