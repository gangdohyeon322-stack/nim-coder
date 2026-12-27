import { spawn } from 'node:child_process';
import type { ToolDefinition } from '../types.ts';

// Git commands that are read-only (safe)
const READONLY_GIT = /^git\s+(status|diff|log|show|blame|remote|ls-files|branch(-v)?|tag(-l)?|config\s+--get|rev-parse|describe|shortlog|whatchanged)\b/i;

// Git commands that are dangerous (require approval even in auto mode)
const DANGEROUS_GIT = /^git\s+(reset\s+--hard|push\s+--force|push\s+-f|push\s+--force-with-lease|clean\s+-fd|checkout\s+--|restore|branch\s+-D|rebase|push\s+--delete|filter-branch|gc\s+--prune=now)\b/i;

// Catastrophic commands that should never be allowed
const CATASTROPHIC = [
  /rm\s+-rf\s+\/(\s|$)/i,
  /rm\s+-rf\s+~(\s|$)/i,
  /del\s+\/s\s+\/q\s+C:\\/i,
  /format\s+[A-Z]:/i,
  /mkfs/i,
  /dd\s+.*of=\/dev\//i,
  /:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;\s*:/i, // Fork bomb
];

export const runCommandTool: ToolDefinition = {
  name: 'run_command',
  description: 'Execute a shell command and return its output. Use for git operations, builds, tests, etc.',
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'Shell command to execute',
      },
    },
    required: ['command'],
  },
  metadata: { readOnly: false, risk: 'high', source: 'builtin' },

  async execute(args: Record<string, unknown>, ctx): Promise<string> {
    const command = args.command as string;
    if (!command) {
      return 'Error: command is required';
    }

    // Check catastrophic commands
    for (const pattern of CATASTROPHIC) {
      if (pattern.test(command)) {
        return `Error: Command blocked for safety: ${command}`;
      }
    }

    // Check if it's a read-only git command
    const isReadonly = READONLY_GIT.test(command.trim());
    const isDangerous = DANGEROUS_GIT.test(command.trim());

    // Determine if approval is needed
    let needsApproval = false;
    if (isDangerous) {
      // Dangerous git commands always need approval, even in auto mode
      needsApproval = true;
    } else if (!isReadonly) {
      // Non-readonly commands need approval unless in auto mode
      needsApproval = ctx.runtimeState.approvalMode !== 'auto';
    }

    if (needsApproval && ctx.requestApproval) {
      const approved = await ctx.requestApproval({
        tool: 'run_command',
        args: { command },
        preview: `Command: ${command}`,
      });
      if (!approved) {
        return 'User declined to run command';
      }
    }

    // Execute command with timeout
    const timeoutMs = 60000; // 60 seconds
    const maxOutput = 16384; // 16KB

    return new Promise((resolve) => {
      const child = spawn(command, {
        shell: true,
        cwd: process.cwd(),
        timeout: timeoutMs,
      });

      let stdout = '';
      let stderr = '';
      let killed = false;

      child.stdout?.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr?.on('data', (data) => {
        stderr += data.toString();
      });

      const timer = setTimeout(() => {
        killed = true;
        child.kill('SIGTERM');
        // On Windows, use taskkill to kill process tree
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/T', '/F', '/PID', child.pid.toString()], { shell: true });
        }
      }, timeoutMs);

      child.on('close', (code) => {
        clearTimeout(timer);

        if (killed) {
          resolve(`Command timed out after ${timeoutMs / 1000} seconds`);
          return;
        }

        let output = stdout;
        if (stderr) {
          output += (output ? '\n' : '') + 'STDERR:\n' + stderr;
        }

        // Truncate if too large
        if (output.length > maxOutput) {
          const half = Math.floor(maxOutput / 2);
          output =
            output.slice(0, half) +
            `\n\n...[truncated ${output.length - maxOutput} bytes]...\n\n` +
            output.slice(-half);
        }

        if (code !== 0) {
          output += `\n\nExit code: ${code}`;
        }

        resolve(output || '(no output)');
      });

      child.on('error', (error) => {
        clearTimeout(timer);
        resolve(`Error executing command: ${error.message}`);
      });
    });
  },
};