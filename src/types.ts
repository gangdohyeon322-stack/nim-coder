// Common internal types — provider-agnostic
// Adapters convert between these and provider SDK types.

export type Role = 'system' | 'user' | 'assistant' | 'tool';

// --- Approval modes (4-level) ---
// ask:       write tools + write run_command require approval each time (read-only git auto-allowed)
// auto-edit: cwd-internal write_file/edit_file auto-approved (color diff log), run_command still asks
// auto:      cwd-internal writes + general run_command auto-approved
// bypass:    all checks skipped (excluded from Shift+Tab cycle; --dangerously-bypass or /mode bypass only)
export type ApprovalMode = 'ask' | 'auto-edit' | 'auto' | 'bypass';

export interface RuntimeState {
  approvalMode: ApprovalMode;
  planMode: boolean; // true blocks all write tools + spawn_agent(readOnly:false)
}

// --- Image content blocks ---
export interface ImageBlock {
  type: 'image';
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  base64: string; // in-memory base64
  filePath?: string; // session storage uses path only (no base64)
}

export type ContentBlock = { type: 'text'; text: string } | ImageBlock;

export interface ToolCall {
  id: string;
  name: string;
  argsJson: string; // raw JSON string from the model
}

export interface InternalMessage {
  role: Role;
  content: string | ContentBlock[];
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

// --- Tool metadata (replaces old safe? field) ---
export interface ToolMetadata {
  readOnly: boolean; // true = no side effects
  risk: 'none' | 'low' | 'high';
  source: 'builtin' | 'mcp' | 'hook' | 'custom';
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  metadata: ToolMetadata;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

// --- Hook config ---
export interface HookConfig {
  postEdit?: string[]; // commands to run after edit_file/write_file
  trustLocalHooks?: boolean; // whether to trust project-local hooks
}

export interface ToolContext {
  cwd: string;
  runtimeState: RuntimeState;
  onEvent?: (event: AgentEvent) => void;
  requestApproval?: (req: ApprovalRequest) => Promise<boolean>;
  signal?: AbortSignal;
  undo?: UndoStack;
  subagentPool?: import('./subagent.ts').SubagentPool;
  currentProvider?: string;
  currentModel?: string;
  hooks?: HookConfig;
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
  | { type: 'modeChange'; mode: ApprovalMode }
  | { type: 'done' }
  | { type: 'error'; error: Error };