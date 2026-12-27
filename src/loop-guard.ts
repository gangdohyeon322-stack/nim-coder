export interface LoopGuardState {
  lastToolCall: string | null;
  consecutiveCount: number;
  maxConsecutive: number;
}

export function createLoopGuard(maxConsecutive = 3): LoopGuardState {
  return {
    lastToolCall: null,
    consecutiveCount: 0,
    maxConsecutive,
  };
}

export function checkLoop(
  state: LoopGuardState,
  toolName: string,
  args: Record<string, unknown>,
  error: string | null
): { shouldStop: boolean; reason?: string } {
  // Create a key for this tool call
  const key = `${toolName}:${JSON.stringify(args)}`;

  if (key === state.lastToolCall) {
    state.consecutiveCount++;

    if (state.consecutiveCount >= state.maxConsecutive) {
      return {
        shouldStop: true,
        reason: `Loop detected: ${toolName} called ${state.consecutiveCount} times consecutively with same arguments${error ? ` (last error: ${error})` : ''}`,
      };
    }
  } else {
    // Different call, reset counter
    state.lastToolCall = key;
    state.consecutiveCount = 1;
  }

  return { shouldStop: false };
}

export function resetLoopGuard(state: LoopGuardState): void {
  state.lastToolCall = null;
  state.consecutiveCount = 0;
}