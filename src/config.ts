import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import type { ApprovalMode, HookConfig } from './types.ts';

export interface ProviderConfig {
  apiKeyEnv: string;
  baseURL?: string;
}

export interface ProfileConfig {
  provider: string;
  model: string;
}

export interface AgentModelConfig {
  provider: string;
  model: string;
}

export interface PermissionsConfig {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
  allow?: string[];
  block?: string[];
  timeoutMs?: number;
}

export interface WebFetchConfig {
  allowDomains?: string[];
  blockDomains?: string[];
}

export type Language = 'auto' | 'en' | 'ko';

export interface NimCoderConfig {
  providers: Record<string, ProviderConfig>;
  profiles: Record<string, ProfileConfig>;
  activeProfile: string;
  model?: string;
  fallbackModels: string[];
  agentModels: Record<string, AgentModelConfig>;
  agentModelsFallback?: 'main' | 'error';
  providerConcurrency: Record<string, number>;
  language?: Language;
  approval: ApprovalMode;
  systemPrompt?: string;
  maxTurns: number;
  maxSubagents: number;
  timeoutMs: number;
  maxOutputBytes: number;

  // New fields
  permissions?: PermissionsConfig;
  hooks?: HookConfig;
  mcpServers?: Record<string, McpServerConfig>;
  webFetch?: WebFetchConfig;
  enablePromptCaching?: boolean;
  contextWindow?: number;
  maxImageBytes?: number;
}

const DEFAULT_CONFIG: NimCoderConfig = {
  providers: {
    anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY' },
    openai: { apiKeyEnv: 'OPENAI_API_KEY' },
    nim: { apiKeyEnv: 'NVAPI_KEY', baseURL: 'https://integrate.api.nvidia.com/v1' },
    litellm: { apiKeyEnv: 'LITELLM_API_KEY', baseURL: 'http://localhost:4000/v1' },
  },
  profiles: {
    claude: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
    gpt: { provider: 'openai', model: 'gpt-4o' },
    nim: { provider: 'nim', model: 'meta/llama-3.1-70b-instruct' },
  },
  activeProfile: 'nim',
  fallbackModels: [],
  agentModels: {},
  agentModelsFallback: 'main',
  providerConcurrency: { nim: 2, anthropic: 2, openai: 2, litellm: 4 },
  language: 'auto',
  approval: 'ask',
  maxTurns: 20,
  maxSubagents: 2,
  timeoutMs: 60000,
  maxOutputBytes: 16384,
  enablePromptCaching: true,
  contextWindow: 128000,
  maxImageBytes: 5 * 1024 * 1024,
};

function getConfigDir(): string {
  return join(homedir(), '.nim-coder');
}

function getConfigPath(): string {
  return join(getConfigDir(), 'config.json');
}

/**
 * Normalize legacy approval mode values for backward compatibility.
 * 'safe' and 'all' both map to 'ask'.
 */
function normalizeApprovalMode(value: unknown): ApprovalMode {
  if (value === 'safe' || value === 'all') {
    console.warn(`⚠ Config: approval "${value}" is deprecated, using "ask" instead.`);
    return 'ask';
  }
  if (value === 'ask' || value === 'auto-edit' || value === 'auto' || value === 'bypass') {
    return value;
  }
  return 'ask';
}

export function loadConfig(cliOverrides: Partial<NimCoderConfig> = {}): NimCoderConfig {
  let fileConfig: Partial<NimCoderConfig> = {};
  const configPath = getConfigPath();

  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, 'utf-8');
      fileConfig = JSON.parse(raw);
    } catch {
      // Corrupt config — back up and use defaults
      const backupPath = `${configPath}.corrupt-${Date.now()}`;
      try {
        renameSync(configPath, backupPath);
        console.warn(`⚠ Config file corrupted, backed up to ${backupPath}. Using defaults.`);
      } catch {
        console.warn('⚠ Config file corrupted. Using defaults.');
      }
    }
  }

  // Merge: defaults < file < CLI
  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    providers: { ...DEFAULT_CONFIG.providers, ...fileConfig.providers },
    profiles: { ...DEFAULT_CONFIG.profiles, ...fileConfig.profiles },
    providerConcurrency: { ...DEFAULT_CONFIG.providerConcurrency, ...fileConfig.providerConcurrency },
    ...cliOverrides,
  };

  // Normalize legacy approval mode
  merged.approval = normalizeApprovalMode(fileConfig.approval ?? cliOverrides.approval ?? DEFAULT_CONFIG.approval);

  return merged;
}

/**
 * Save config to disk. Only serializes config structure — never reads
 * process.env values into the file. API keys are referenced by env var
 * name only (apiKeyEnv field). This prevents secret leakage.
 */
export function saveConfig(config: NimCoderConfig): void {
  const dir = getConfigDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const path = getConfigPath();
  const tmpPath = `${path}.tmp-${Date.now()}`;

  // Serialize only the config structure — no env var values
  const serializable = {
    providers: config.providers,
    profiles: config.profiles,
    activeProfile: config.activeProfile,
    model: config.model,
    fallbackModels: config.fallbackModels,
    agentModels: config.agentModels,
    agentModelsFallback: config.agentModelsFallback,
    providerConcurrency: config.providerConcurrency,
    language: config.language,
    approval: config.approval,
    systemPrompt: config.systemPrompt,
    maxTurns: config.maxTurns,
    maxSubagents: config.maxSubagents,
    timeoutMs: config.timeoutMs,
    maxOutputBytes: config.maxOutputBytes,
    permissions: config.permissions,
    hooks: config.hooks,
    mcpServers: config.mcpServers,
    webFetch: config.webFetch,
    enablePromptCaching: config.enablePromptCaching,
    contextWindow: config.contextWindow,
    maxImageBytes: config.maxImageBytes,
  };

  writeFileSync(tmpPath, JSON.stringify(serializable, null, 2), 'utf-8');
  renameSync(tmpPath, path);
}

export function getApiKey(providerName: string, providers: Record<string, ProviderConfig>): string | undefined {
  const provider = providers[providerName];
  if (!provider) return undefined;
  return process.env[provider.apiKeyEnv];
}

export function getActiveProfile(config: NimCoderConfig): ProfileConfig {
  const profile = config.profiles[config.activeProfile];
  if (!profile) {
    throw new Error(`Active profile "${config.activeProfile}" not found in config`);
  }
  return profile;
}