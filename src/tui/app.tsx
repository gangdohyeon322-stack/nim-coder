// Main Ink TUI application with real approval prompts, per-turn session save, and undo integration.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { render, Text, Box, useInput, useApp } from 'ink';
import type { InternalMessage, AgentEvent, ApprovalRequest } from '../types.ts';
import type { NimCoderConfig } from '../config.ts';
import { Agent } from '../agent.ts';
import { UndoManager } from '../undo.ts';
import { SubagentPool } from '../subagent.ts';
import { executeCommand, type CommandContext } from '../commands.ts';
import { expandAtReferences } from '../context.ts';
import { saveSession, type Session } from '../session.ts';

// --- Approval state ---
interface PendingApproval {
  req: ApprovalRequest;
  resolve: (approved: boolean) => void;
}

// --- Tools that require approval when not in auto mode ---
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);

// Dangerous git patterns that always require approval (even in auto mode)
const DANGEROUS_GIT =
  /git\s+(reset\s+--hard|push\s+--force|push\s+-f|push\s+--force-with-lease|clean\s+-fd|checkout\s+--|restore|branch\s+-D|rebase|push\s+--delete)\b/i;

// Read-only git commands that never need approval
const READONLY_GIT =
  /^git\s+(status|diff|log|show|blame|remote|ls-files|branch(-v)?|tag(-l)?|config\s+--get|rev-parse|describe|shortlog|whatchanged)\b/i;

interface AppProps {
  config: NimCoderConfig;
  initialHistory: InternalMessage[];
  session: Session;
  onExit: () => void;
}

export function App({ config, initialHistory, session, onExit }: AppProps) {
  const { exit } = useApp();
  const [history, setHistory] = useState<InternalMessage[]>(initialHistory);
  const [input, setInput] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [statusLine, setStatusLine] = useState('');
  const [showCursor, setShowCursor] = useState(true);

  // Approval state
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const autoApprovedTools = useRef<Set<string>>(new Set());

  const undoManager = useRef(new UndoManager());
  const subagentPool = useRef(new SubagentPool(config));
  const abortController = useRef<AbortController | null>(null);
  const inputHistory = useRef<string[]>([]);
  const historyIndex = useRef(-1);

  const currentProvider = config.profiles[config.activeProfile]?.provider || 'nim';
  const currentModel = config.model || config.profiles[config.activeProfile]?.model || '';

  // --- Approval request handler (passed to agent via ToolContext) ---
  const requestApproval = useCallback(
    (req: ApprovalRequest): Promise<boolean> => {
      return new Promise((resolve) => {
        setPendingApproval({ req, resolve });
      });
    },
    []
  );

  // --- Decide if a tool call needs approval ---
  const needsApproval = useCallback(
    (toolName: string, args: Record<string, unknown>): boolean => {
      // Already auto-approved this session?
      if (autoApprovedTools.current.has(toolName)) return false;

      // Auto mode: only dangerous git and cwd-external writes need approval
      if (config.approval === 'auto') {
        if (toolName === 'run_command') {
          const cmd = (args.command as string) || '';
          if (DANGEROUS_GIT.test(cmd.trim())) return true;
          if (READONLY_GIT.test(cmd.trim())) return false;
          // Non-readonly shell commands in auto mode: still approve
          return true;
        }
        // write_file / edit_file in auto mode: approve if path is outside cwd
        if (WRITE_TOOLS.has(toolName)) {
          const path = (args.path as string) || '';
          const absPath = path.startsWith('/') || /^[A-Z]:/i.test(path) ? path : undefined;
          if (absPath) {
            // Absolute path — check if outside cwd
            const { resolve: pathResolve } = require('node:path');
            const cwd = process.cwd();
            const resolved = pathResolve(absPath);
            if (!resolved.startsWith(cwd)) return true;
          }
          return false;
        }
        return false;
      }

      // Safe mode: write tools + non-readonly run_command need approval
      if (WRITE_TOOLS.has(toolName)) return true;
      if (toolName === 'run_command') {
        const cmd = (args.command as string) || '';
        if (READONLY_GIT.test(cmd.trim())) return false;
        return true;
      }

      // All mode: everything needs approval
      return true;
    },
    [config.approval]
  );

  const commandCtx: CommandContext = {
    config,
    history,
    undoManager: undoManager.current,
    subagentPool: subagentPool.current,
    currentProvider,
    currentModel,
    onEvent: (event) => {
      if (event.type === 'retry') {
        setStatusLine(`Retry ${event.attempt}/${event.maxAttempts} — ${event.delayMs / 1000}s...`);
      } else if (event.type === 'modelFallback') {
        setStatusLine(`Fallback: ${event.from} → ${event.to}`);
      }
    },
    exit: () => {
      exit();
      onExit();
    },
  };

  // Cursor blink
  useEffect(() => {
    const timer = setInterval(() => setShowCursor((c) => !c), 500);
    return () => clearInterval(timer);
  }, []);

  // --- Input handling ---
  useInput((char, key) => {
    // Approval prompt takes priority
    if (pendingApproval) {
      if (char === 'y' || char === 'Y' || char === '1') {
        pendingApproval.resolve(true);
        setPendingApproval(null);
        return;
      }
      if (char === 'n' || char === 'N' || char === '2') {
        pendingApproval.resolve(false);
        setPendingApproval(null);
        return;
      }
      if (char === 'a' || char === 'A' || char === '3') {
        autoApprovedTools.current.add(pendingApproval.req.tool);
        pendingApproval.resolve(true);
        setPendingApproval(null);
        return;
      }
      if (key.escape) {
        pendingApproval.resolve(false);
        setPendingApproval(null);
        return;
      }
      return;
    }

    if (isRunning) {
      if (key.escape) {
        abortController.current?.abort();
        setIsRunning(false);
        setStreamText('');
        setStatusLine('Aborted.');
        return;
      }
      if (key.ctrl && char === 'l') {
        console.clear();
        return;
      }
      return;
    }

    if (key.escape) {
      setInput('');
      return;
    }

    if (key.ctrl && char === 'l') {
      console.clear();
      return;
    }

    if (key.return) {
      if (input.trim()) {
        inputHistory.current.push(input);
        historyIndex.current = inputHistory.current.length;
        handleSubmit(input);
        setInput('');
      }
      return;
    }

    if (key.backspace || key.delete) {
      setInput((prev) => prev.slice(0, -1));
      return;
    }

    if (key.upArrow) {
      if (historyIndex.current > 0) {
        historyIndex.current--;
        setInput(inputHistory.current[historyIndex.current] || '');
      }
      return;
    }

    if (key.downArrow) {
      if (historyIndex.current < inputHistory.current.length - 1) {
        historyIndex.current++;
        setInput(inputHistory.current[historyIndex.current] || '');
      } else {
        historyIndex.current = inputHistory.current.length;
        setInput('');
      }
      return;
    }

    if (char && !key.ctrl && !key.meta) {
      setInput((prev) => prev + char);
    }
  });

  // --- Save session after each turn ---
  const saveCurrentSession = useCallback(
    (newHistory: InternalMessage[]) => {
      session.messages = newHistory;
      session.provider = currentProvider;
      session.model = currentModel;
      try {
        saveSession(session);
      } catch {
        // Non-fatal: session save failure shouldn't crash the app
      }
    },
    [session, currentProvider, currentModel]
  );

  async function handleSubmit(text: string) {
    // Check for slash commands
    const cmdResult = await executeCommand(text, commandCtx);
    if (cmdResult) {
      const newHistory = [
        ...history,
        { role: 'user' as const, content: text },
        { role: 'assistant' as const, content: cmdResult.output },
      ];
      setHistory(newHistory);
      saveCurrentSession(newHistory);
      if (cmdResult.shouldExit) return;
      return;
    }

    // Expand @file references
    const { text: expandedText } = expandAtReferences(text, process.cwd());

    // Run agent
    setIsRunning(true);
    setStreamText('');
    setStatusLine('Thinking...');
    abortController.current = new AbortController();

    const agent = new Agent({
      config,
      onEvent: (event) => {
        if (event.type === 'text') {
          setStreamText((prev) => prev + event.text);
        } else if (event.type === 'toolStart') {
          setStatusLine(`Running: ${event.name}...`);
        } else if (event.type === 'toolEnd') {
          setStatusLine(event.isError ? `Error: ${event.name}` : `Done: ${event.name}`);
        } else if (event.type === 'retry') {
          setStatusLine(`Retry ${event.attempt}/${event.maxAttempts} — ${event.delayMs / 1000}s...`);
        } else if (event.type === 'subagentStart') {
          setStatusLine(`Sub-agent [${event.role}] started (${event.provider}/${event.model})...`);
        } else if (event.type === 'subagentEnd') {
          setStatusLine(`Sub-agent ${event.status}.`);
        }
      },
      signal: abortController.current.signal,
      subagentPool: subagentPool.current,
    });

    try {
      const newHistory = await agent.run(expandedText, history, {
        requestApproval,
        needsApproval,
        undo: undoManager.current,
        currentProvider,
        currentModel,
      });
      setHistory(newHistory);
      saveCurrentSession(newHistory);
      setStatusLine('');
    } catch (error) {
      const newHistory = [
        ...history,
        { role: 'user' as const, content: text },
        { role: 'assistant' as const, content: `Error: ${(error as Error).message}` },
      ];
      setHistory(newHistory);
      saveCurrentSession(newHistory);
      setStatusLine('');
    } finally {
      setIsRunning(false);
      setStreamText('');
      abortController.current = null;
    }
  }

  // --- Render ---
  return (
    <Box flexDirection="column" height={process.stdout.rows - 2 || 24}>
      {/* Message history */}
      <Box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1}>
        {history.map((msg, i) => (
          <Box key={i} flexDirection="column" marginBottom={1}>
            {msg.role === 'user' && (
              <Text>
                <Text color="cyan">You: </Text>
                {msg.content}
              </Text>
            )}
            {msg.role === 'assistant' && (
              <Text>
                <Text color="green">Agent: </Text>
                {msg.content}
              </Text>
            )}
            {msg.role === 'tool' && (
              <Text dimColor>
                [{msg.name}] {msg.content.slice(0, 100)}
                {msg.content.length > 100 ? '...' : ''}
              </Text>
            )}
          </Box>
        ))}

        {/* Streaming text */}
        {streamText && (
          <Box flexDirection="column">
            <Text color="green">Agent: </Text>
            <Text>{streamText}</Text>
          </Box>
        )}
      </Box>

      {/* Approval prompt */}
      {pendingApproval && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="yellow"
          paddingLeft={1}
          paddingRight={1}
          marginBottom={1}
        >
          <Text bold color="yellow">
            Approval Required: {pendingApproval.req.tool}
          </Text>
          <Box marginTop={1} marginBottom={1}>
            <Text>{pendingApproval.req.preview}</Text>
          </Box>
          <Text>
            <Text color="green">y</Text> — Allow once{'  '}
            <Text color="red">n</Text> — Deny{'  '}
            <Text color="cyan">a</Text> — Auto-approve for session{'  '}
            <Text dimColor>Esc — Deny</Text>
          </Text>
        </Box>
      )}

      {/* Status line */}
      {statusLine && !pendingApproval && (
        <Box paddingLeft={1}>
          <Text color="yellow" dimColor>
            {statusLine}
          </Text>
        </Box>
      )}

      {/* Input line */}
      {!pendingApproval && (
        <Box paddingLeft={1} paddingRight={1}>
          <Text color="cyan">{'>'} </Text>
          <Text>{input}</Text>
          {showCursor && !isRunning && <Text>▌</Text>}
        </Box>
      )}

      {/* Help hint */}
      <Box paddingLeft={1}>
        <Text dimColor>
          /help for commands · @file to attach · !cmd for shell · Esc to abort · Ctrl+L to clear
        </Text>
      </Box>
    </Box>
  );
}

export function startTUI(
  config: NimCoderConfig,
  initialHistory: InternalMessage[],
  session: Session
): Promise<void> {
  return new Promise((resolve) => {
    const { unmount } = render(
      <App
        config={config}
        initialHistory={initialHistory}
        session={session}
        onExit={() => {
          unmount();
          resolve();
        }}
      />
    );
  });
}