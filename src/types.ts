// Common internal types — provider-agnostic
// Adapters convert between these and provider SDK types.

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  argsJson: string; // raw JSON string from the model
}

export interface InternalMessage {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string; // for role: 'tool'
  name?: string; // tool name for role: 'tool'
}

export type StreamEvent =
  | { type: 'textDelta'; text: string }
  | { type: 'toolCallDelta'; toolCall: Partial<ToolCall> & { index: number } }
  | { type: 'done'; message: InternalMessage }
  | { type: 'error'; error: Error };

export interface ChatRequest {
  model: string;
  messages: InternalMessage[];
  tools?: ToolDefinition[];
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  message: InternalMessage;
  usage?: { promptTokens: number; completionTokens: number };
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  safe?: boolean; // true = no approval needed
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

export interface ToolContext {
  cwd: string;
  approvalMode: 'safe' | 'all' | 'auto';
  onEvent?: (event: AgentEvent) => void;
  requestApproval?: (req: ApprovalRequest) => Promise<boolean>;
  signal?: AbortSignal;
  undo?: UndoStack;
  subagentPool?: import('./subagent.ts').SubagentPool;
  currentProvider?: string;
  currentModel?: string;
}

export interface ApprovalRequest {
  tool: string;
  args: Record<string, unknown>;
  preview: string; // diff or command text
}

export interface UndoStack {
  push(path: string, content: string): void;
  pushIfExists(path: string): void;
  undo(): Promise<{ path: string; restored: string } | null>;
}

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'toolStart'; name: string; args: Record<string, unknown> }
  | { type: 'toolEnd'; name: string; result: string; isError: boolean }
  | { type: 'approvalRequest'; req: ApprovalRequest }
  | { type: 'retry'; attempt: number; maxAttempts: number; delayMs: number }
  | { type: 'modelFallback'; from: string; to: string }
  | { type: 'subagentStart'; id: string; role: string; provider: string; model: string }
  | { type: 'subagentEnd'; id: string; status: 'done' | 'error' }
  | { type: 'planModeToggle'; enabled: boolean }
  | { type: 'done' }
  | { type: 'error'; error: Error };