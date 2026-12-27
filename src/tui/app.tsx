// Main Ink TUI application with 4-level approval modes, Shift+Tab cycling,
// bypass warning, persistent allow rules (p), and per-turn session save.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { render, Text, Box, useInput, useApp } from 'ink';
import chalk from 'chalk';
import type { InternalMessage, AgentEvent, ApprovalRequest, ApprovalMode, RuntimeState } from '../types.ts';
import type { NimCoderConfig } from '../config.ts';
import { Agent } from '../agent.ts';
import { UndoManager } from '../undo.ts';
import { SubagentPool } from '../subagent.ts';
import { executeCommand, type CommandContext } from '../commands.ts';
import { expandAtReferences } from '../context.ts';
import { saveSession, type Session } from '../session.ts';
import { saveConfig } from '../config.ts';
import { extractPatternKey } from '../permissions.ts';

// --- Approval state ---
interface PendingApproval {
  req: ApprovalRequest;
  resolve: (approved: boolean, persist?: boolean) => void;
}

// Mode cycle for Shift+Tab: ask -> auto-edit -> auto -> plan -> ask
// (bypass is excluded from cycling)
const MODE_CYCLE: ApprovalMode[] = ['ask', 'auto-edit', 'auto'];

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

  // Runtime state (approval mode + plan mode)
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>(config.approval);
  const [planMode, setPlanMode] = useState(false);

  // Approval state
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const sessionAutoApproved = useRef<Set<string>>(new Set());

  const undoManager = useRef(new UndoManager());
  const subagentPool = useRef(new SubagentPool(config));
  const abortController = useRef<AbortController | null>(null);
  const inputHistory = useRef<string[]>([]);
  const historyIndex = useRef(-1);

  const currentProvider = config.profiles[config.activeProfile]?.provider || 'nim';
  const currentModel = config.model || config.profiles[config.activeProfile]?.model || '';

  const runtimeState: RuntimeState = { approvalMode, planMode };

  // --- Approval request handler ---
  const requestApproval = useCallback(
    (req: ApprovalRequest): Promise<boolean> => {
      return new Promise((resolve) => {
        setPendingApproval({
          req,
          resolve: (approved: boolean, persist?: boolean) => {
            if (persist && approved) {
              // Save pattern to config.permissions.allow
              const pattern = extractPatternKey(req.tool, req.args);
              if (!config.permissions) config.permissions = { allow: [], ask: [], deny: [] };
              if (!config.permissions.allow) config.permissions.allow = [];
              if (!config.permissions.allow.includes(pattern)) {
                config.permissions.allow.push(pattern);
                saveConfig(config);
              }
            }
            resolve(approved);
          },
        });
      });
    },
    [config]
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

  // --- Mode badge for status bar ---
  const modeBadge = planMode
    ? chalk.bgYellow.black(' PLAN MODE ')
    : approvalMode === 'bypass'
      ? chalk.bgRed.white(' ⚠ BYPASS ')
      : approvalMode === 'auto-edit'
        ? chalk.bgBlue.white(' AUTO-EDIT ')
        : approvalMode === 'auto'
          ? chalk.bgGreen.black(' AUTO ')
          : chalk.bgCyan.black(' ASK ');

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
        // Session auto-approve: add pattern to session set
        const pattern = extractPatternKey(pendingApproval.req.tool, pendingApproval.req.args);
        sessionAutoApproved.current.add(pattern);
        sessionAutoApproved.current.add(pendingApproval.req.tool);
        pendingApproval.resolve(true);
        setPendingApproval(null);
        return;
      }
      if (char === 'p' || char === 'P' || char === '4') {
        // Persist to config.permissions.allow
        pendingApproval.resolve(true, true);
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

    // Shift+Tab or Ctrl+P: cycle modes (ask -> auto-edit -> auto -> plan -> ask)
    // bypass is NOT in the cycle
    if ((key.shift && key.tab) || (key.ctrl && char === 'p')) {
      if (planMode) {
        // Exit plan mode, go to first non-plan mode
        setPlanMode(false);
        setApprovalMode('ask');
      } else {
        const currentIdx = MODE_CYCLE.indexOf(approvalMode);
        const nextIdx = (currentIdx + 1) % (MODE_CYCLE.length + 1); // +1 for plan
        if (nextIdx === MODE_CYCLE.length) {
          setPlanMode(true);
        } else {
          setApprovalMode(MODE_CYCLE[nextIdx]);
          setPlanMode(false);
        }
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
        // Non-fatal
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
        undo: undoManager.current,
        currentProvider,
        currentModel,
        runtimeState,
        sessionAutoApproved: sessionAutoApproved.current,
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
                {typeof msg.content === 'string' ? msg.content : '[content]'}
              </Text>
            )}
            {msg.role === 'assistant' && (
              <Text>
                <Text color="green">Agent: </Text>
                {typeof msg.content === 'string' ? msg.content : '[content]'}
              </Text>
            )}
            {msg.role === 'tool' && (
              <Text dimColor>
                [{msg.name}] {typeof msg.content === 'string' ? msg.content.slice(0, 100) : '[content]'}
                {typeof msg.content === 'string' && msg.content.length > 100 ? '...' : ''}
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
            <Text color="cyan">a</Text> — Session allow{'  '}
            <Text color="magenta">p</Text> — Save to config{'  '}
            <Text dimColor>Esc — Deny</Text>
          </Text>
        </Box>
      )}

      {/* Status bar with mode badge */}
      <Box paddingLeft={1} paddingRight={1}>
        <Text>{modeBadge}</Text>
        <Text> </Text>
        <Text dimColor>{currentProvider}/{currentModel}</Text>
        {statusLine && !pendingApproval && (
          <Text> <Text color="yellow" dimColor>{statusLine}</Text></Text>
        )}
      </Box>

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
          /help · @file · !cmd · Esc abort · Ctrl+L clear · Shift+Tab or Ctrl+P cycle mode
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