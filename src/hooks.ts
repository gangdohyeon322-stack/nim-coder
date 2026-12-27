// Post-edit hooks: run lint/typecheck commands after edit_file/write_file.
// Global config hooks are trusted; project-local hooks require user confirmation.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HookConfig } from './types.ts';

const HOOK_TIMEOUT_MS = 30000; // 30 seconds
const HOOK_MAX_OUTPUT = 16384; // 16KB
const MAX_CONSECUTIVE_FAILURES = 3;

export interface HookResult {
  success: boolean;
  output: string;
  exitCode: number | null;
  timedOut: boolean;
}

export interface HookContext {
  cwd: string;
  config: HookConfig;
  trustLocalHooks: boolean; // whether project-local hooks are trusted
  onEvent?: (event: { type: 'hookStart'; command: string } | { type: 'hookEnd'; command: string; result: HookResult }) => void;
}

/**
 * Load project-local hooks from .nim-coder/hooks.json if it exists.
 */
export function loadProjectHooks(cwd: string): HookConfig | null {
  const hooksPath = join(cwd, '.nim-coder', 'hooks.json');
  if (!existsSync(hooksPath)) return null;

  try {
    const raw = readFileSync(hooksPath, 'utf-8');
    return JSON.parse(raw) as HookConfig;
  } catch {
    return null;
  }
}

/**
 * Run a single hook command with timeout and output limits.
 */
async function runHookCommand(command: string, cwd: string): Promise<HookResult> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      shell: true,
      cwd,
      timeout: HOOK_TIMEOUT_MS,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (result: HookResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
      // Truncate if too large
      if (stdout.length > HOOK_MAX_OUTPUT) {
        stdout = stdout.slice(0, HOOK_MAX_OUTPUT) + '\n...[truncated]';
      }
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
      if (stderr.length > HOOK_MAX_OUTPUT) {
        stderr = stderr.slice(0, HOOK_MAX_OUTPUT) + '\n...[truncated]';
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      // On Windows, use taskkill to kill process tree
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/T', '/F', '/PID', child.pid.toString()], { shell: true });
      }
      finish({
        success: false,
        output: `Hook timed out after ${HOOK_TIMEOUT_MS / 1000}s`,
        exitCode: null,
        timedOut: true,
      });
    }, HOOK_TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timer);
      const output = [stdout, stderr].filter(Boolean).join('\n');
      finish({
        success: code === 0,
        output: output || '(no output)',
        exitCode: code,
        timedOut: false,
      });
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      finish({
        success: false,
        output: `Hook error: ${error.message}`,
        exitCode: null,
        timedOut: false,
      });
    });
  });
}

/**
 * Run all post-edit hooks. Returns combined results.
 * Skips if in plan mode or readOnly sub-agent context.
 */
export async function runPostEditHooks(
  ctx: HookContext,
  skipIfPlanMode: boolean = false
): Promise<HookResult[]> {
  const results: HookResult[] = [];
  const hooks = ctx.config.postEdit || [];

  if (hooks.length === 0) return results;

  let consecutiveFailures = 0;

  for (const command of hooks) {
    // Skip if too many consecutive failures
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      results.push({
        success: false,
        output: `Skipped: ${MAX_CONSECUTIVE_FAILURES} consecutive hook failures`,
        exitCode: null,
        timedOut: false,
      });
      continue;
    }

    ctx.onEvent?.({ type: 'hookStart', command });

    const result = await runHookCommand(command, ctx.cwd);

    ctx.onEvent?.({ type: 'hookEnd', command, result });

    results.push(result);

    if (result.success) {
      consecutiveFailures = 0;
    } else {
      consecutiveFailures++;
    }
  }

  return results;
}

/**
 * Check if project-local hooks need user trust confirmation.
 * Returns true if hooks exist but are not yet trusted.
 */
export function needsHookTrust(cwd: string, trustedHooks: Set<string>): boolean {
  const projectHooks = loadProjectHooks(cwd);
  if (!projectHooks?.postEdit?.length) return false;

  // Check if these specific hooks have been trusted
  const hookKey = JSON.stringify(projectHooks.postEdit);
  return !trustedHooks.has(hookKey);
}