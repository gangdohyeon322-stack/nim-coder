// LCS-based line diff with colored rendering for approval previews and /diff.

import chalk from 'chalk';
import { normalizeNewlines } from './fsx.ts';

export type DiffLine =
  | { type: 'context'; text: string }
  | { type: 'add'; text: string }
  | { type: 'del'; text: string };

/** Compute an LCS-based line diff between two texts. Both are newline-normalized. */
export function computeDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = normalizeNewlines(oldText).split('\n');
  const newLines = normalizeNewlines(newText).split('\n');

  const m = oldLines.length;
  const n = newLines.length;

  // LCS table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (oldLines[i - 1] === newLines[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // Backtrack to build diff
  const result: DiffLine[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      result.push({ type: 'context', text: oldLines[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.push({ type: 'add', text: newLines[j - 1] });
      j--;
    } else {
      result.push({ type: 'del', text: oldLines[i - 1] });
      i--;
    }
  }

  result.reverse();
  return result;
}

/** Render a diff with colors: red for deletions, green for additions, dim for context. */
export function renderDiff(diff: DiffLine[], maxLines = 40): string {
  const lines: string[] = [];
  let shown = 0;

  for (const line of diff) {
    if (shown >= maxLines) {
      lines.push(chalk.dim(`... (${diff.length - shown} more lines)`));
      break;
    }
    if (line.type === 'add') {
      lines.push(chalk.green(`+ ${line.text}`));
    } else if (line.type === 'del') {
      lines.push(chalk.red(`- ${line.text}`));
    } else {
      lines.push(chalk.dim(`  ${line.text}`));
    }
    shown++;
  }

  return lines.join('\n');
}

/** Produce a compact stat summary: +adds -dels. */
export function diffStat(diff: DiffLine[]): { adds: number; dels: number } {
  let adds = 0;
  let dels = 0;
  for (const line of diff) {
    if (line.type === 'add') adds++;
    if (line.type === 'del') dels++;
  }
  return { adds, dels };
}