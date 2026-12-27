// Permission/evaluation policy layer.
// All tool calls (builtin, spawn_agent, hooks, MCP, web_fetch) pass through
// this single function. Priority order is strict.

import { resolve, relative } from 'node:path';
import type { ApprovalMode, RuntimeState, ToolMetadata } from './types.ts';
import type { NimCoderConfig } from './config.ts';

export type PermissionResult = 'allow' | 'ask' | 'block';

// Catastrophic commands that are always blocked regardless of mode.
const CATASTROPHIC_PATTERNS: RegExp[] = [
  /rm\s+-rf\s+\/(\s|$|home|root|usr|etc|var|bin|sbin|lib)/i,
  /rm\s+-rf\s+~(\s|$)/i,
  /rd\s+\/s\s+\/q\s+C:\\/i,
  /del\s+\/s\s+\/q\s+C:\\/i,
  /format\s+[A-Z]:/i,
  /mkfs/i,
  /dd\s+.*of=\/dev\//i,
  /:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;\s*:/i, // fork bomb
];

// Dangerous git commands that always require confirmation (even in bypass).
const DANGEROUS_GIT_PATTERNS: RegExp[] = [
  /git\s+reset\s+--hard/i,
  /git\s+push\s+--force/i,
  /git\s+push\s+-f(\s|$)/i,
  /git\s+push\s+--force-with-lease/i,
  /git\s+clean\s+-fd/i,
  /git\s+checkout\s+--/i,
  /git\s+restore/i,
  /git\s+branch\s+-D/i,
  /git\s+rebase/i,
  /git\s+push\s+--delete/i,
];

// Read-only git commands that are always allowed.
const READONLY_GIT_PATTERNS: RegExp[] = [
  /^git\s+(status|diff|log|show|blame|remote|ls-files|branch(-v)?|tag(-l)?|config\s+--get|rev-parse|describe|shortlog|whatchanged)\b/i,
];

/**
 * Check if a command string matches a catastrophic pattern.
 */
export function isCatastrophic(command: string): boolean {
  return CATASTROPHIC_PATTERNS.some((p) => p.test(command));
}

/**
 * Check if a git command is dangerous (requires confirmation even in bypass).
 */
export function isDangerousGit(command: string): boolean {
  return DANGEROUS_GIT_PATTERNS.some((p) => p.test(command));
}

/**
 * Check if a git command is read-only (always allowed).
 */
export function isReadonlyGit(command: string): boolean {
  return READONLY_GIT_PATTERNS.some((p) => p.test(command.trim()));
}

/**
 * Check if a path is outside the cwd.
 */
export function isOutsideCwd(filePath: string, cwd: string): boolean {
  const absPath = resolve(filePath);
  const rel = relative(cwd, absPath);
  return rel.startsWith('..') || resolve(rel) !== absPath;
}

/**
 * Match a tool call against a permission pattern.
 * Patterns: "tool_name", "tool_name(arg_pattern)", "tool_name(glob*)"
 */
export function matchPattern(pattern: string, toolName: string, args: Record<string, unknown>): boolean {
  // Simple tool name match
  if (pattern === toolName) return true;

  // Tool name + argument pattern: "run_command(npm test)"
  const match = pattern.match(/^([^(]+)\((.+)\)$/);
  if (!match) return false;

  const [, patternTool, argPattern] = match;
  if (patternTool !== toolName) return false;

  // Check if any relevant arg matches the pattern
  for (const value of Object.values(args)) {
    if (typeof value === 'string') {
      // Convert glob pattern to regex
      const regex = new RegExp(
        '^' + argPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
        'i'
      );
      if (regex.test(value)) return true;
    }
  }
  return false;
}

/**
 * Check if any pattern in the list matches the tool call.
 */
function matchesAny(patterns: string[] | undefined, toolName: string, args: Record<string, unknown>): boolean {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((p) => matchPattern(p, toolName, args));
}

/**
 * Main permission evaluation function.
 * Priority order (highest first):
 * 1. Catastrophic denylist — always block (even bypass)
 * 2. Deny rules — block (even bypass)
 * 3. Plan mode — block write tools
 * 4. Cwd-external writes / dangerous git — ask (even bypass)
 * 5. Ask rules — ask
 * 6. Session auto-approved — allow
 * 7. Allow rules — allow
 * 8. Approval mode default
 */
export function evaluatePermission(
  toolName: string,
  args: Record<string, unknown>,
  metadata: ToolMetadata,
  runtimeState: RuntimeState,
  config: NimCoderConfig,
  sessionAutoApproved: Set<string>,
  cwd: string
): PermissionResult {
  // 1. Catastrophic denylist — always block
  if (toolName === 'run_command') {
    const cmd = (args.command as string) || '';
    if (isCatastrophic(cmd)) return 'block';
  }

  // 2. Deny rules
  if (matchesAny(config.permissions?.deny, toolName, args)) return 'block';

  // 3. Plan mode — block write tools
  if (runtimeState.planMode && !metadata.readOnly) return 'block';

  // 4. Cwd-external writes / dangerous git — ask (even in bypass)
  if (toolName === 'run_command') {
    const cmd = (args.command as string) || '';
    if (isDangerousGit(cmd)) return 'ask';
  }
  if ((toolName === 'write_file' || toolName === 'edit_file') && !metadata.readOnly) {
    const path = (args.path as string) || '';
    if (path && isOutsideCwd(path, cwd)) return 'ask';
  }

  // 5. Ask rules
  if (matchesAny(config.permissions?.ask, toolName, args)) return 'ask';

  // 6. Session auto-approved
  const patternKey = `${toolName}(${Object.values(args).filter((v) => typeof v === 'string').join(',')})`;
  if (sessionAutoApproved.has(patternKey) || sessionAutoApproved.has(toolName)) return 'allow';

  // 7. Allow rules
  if (matchesAny(config.permissions?.allow, toolName, args)) return 'allow';

  // 8. Approval mode default
  switch (runtimeState.approvalMode) {
    case 'bypass':
      return 'allow';
    case 'auto':
      if (metadata.readOnly) return 'allow';
      // cwd-internal writes and general run_command are allowed
      if (toolName === 'write_file' || toolName === 'edit_file') {
        const path = (args.path as string) || '';
        if (path && !isOutsideCwd(path, cwd)) return 'allow';
      }
      if (toolName === 'run_command') {
        const cmd = (args.command as string) || '';
        if (isReadonlyGit(cmd)) return 'allow';
        return 'allow'; // auto mode allows general commands
      }
      return 'allow';
    case 'auto-edit':
      if (metadata.readOnly) return 'allow';
      if (toolName === 'write_file' || toolName === 'edit_file') {
        const path = (args.path as string) || '';
        if (path && !isOutsideCwd(path, cwd)) return 'allow';
      }
      return 'ask';
    case 'ask':
    default:
      if (metadata.readOnly) return 'allow';
      // Read-only git is auto-allowed
      if (toolName === 'run_command') {
        const cmd = (args.command as string) || '';
        if (isReadonlyGit(cmd)) return 'allow';
      }
      return 'ask';
  }
}

/**
 * Extract a pattern key for session auto-approval.
 */
export function extractPatternKey(toolName: string, args: Record<string, unknown>): string {
  const argValues = Object.values(args)
    .filter((v) => typeof v === 'string')
    .map((v) => (v.length > 50 ? v.slice(0, 50) + '...' : v));
  return `${toolName}(${argValues.join(',')})`;
}