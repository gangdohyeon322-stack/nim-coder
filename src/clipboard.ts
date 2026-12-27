// Clipboard helpers for /copy. Uses clip.exe on Windows, pbcopy on macOS, xclip on Linux.

import { spawn } from 'node:child_process';

/** Extract the last fenced code block from text, or the whole text if none. */
export function extractLastCodeBlock(text: string): string {
  const matches = [...text.matchAll(/```[\w]*\n([\s\S]*?)```/g)];
  if (matches.length === 0) return text;
  return matches[matches.length - 1][1].trim();
}

/** Copy text to the system clipboard. Returns true on success. */
export async function copyToClipboard(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    let cmd: string;
    let args: string[];

    if (process.platform === 'win32') {
      cmd = 'clip.exe';
      args = [];
    } else if (process.platform === 'darwin') {
      cmd = 'pbcopy';
      args = [];
    } else {
      // Linux: try xclip, fall back to xsel
      cmd = 'xclip';
      args = ['-selection', 'clipboard'];
    }

    try {
      const child = spawn(cmd, args, { shell: process.platform === 'win32' });

      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      child.on('close', (code) => finish(code === 0));
      child.on('error', () => finish(false));

      // Safety timeout
      setTimeout(() => finish(false), 5000);

      child.stdin.write(text);
      child.stdin.end();
    } catch {
      resolve(false);
    }
  });
}