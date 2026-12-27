# nim-coder

A multi-provider terminal coding agent — like Claude Code, but you bring your own API keys.

Supports **NVIDIA NIM**, **Anthropic (Claude)**, **OpenAI**, and any **OpenAI-compatible** endpoint (LiteLLM, local proxies, etc.) through a unified provider adapter layer.

## Features

- **Multi-provider**: Switch between Claude, GPT, NIM, and LiteLLM mid-session with `/provider` and `/model`
- **ReAct agent loop**: Multi-step reasoning with tool calls, streaming output, and safety guards
- **Tools**: read_file, write_file, list_files, grep, run_command, think — with approval prompts for destructive operations
- **Sub-agents**: Spawn parallel sub-agents with role-based model routing (`spawn_agent`)
- **Safety**: Atomic file writes, git command classification, loop detection, output truncation, binary file guards
- **Sessions**: Save/resume conversations with `--resume`
- **Slash commands**: `/help`, `/btw`, `/copy`, `/undo`, `/diff`, `/context`, `/doctor`, `/agents`, `/plan`
- **Keyboard shortcuts**: Esc (abort), ↑/↓ (input history), Ctrl+L (clear screen)

## Installation

```bash
git clone https://github.com/yourusername/nim-coder.git
cd nim-coder
npm install
```

## Configuration

### 1. Set API keys (environment variables)

```bash
# NVIDIA NIM (free tier available at build.nvidia.com)
export NVAPI_KEY=nvapi-xxxxxxxxxxxxx

# Anthropic (optional)
export ANTHROPIC_API_KEY=sk-ant-xxxxxxxxxxxxx

# OpenAI (optional)
export OPENAI_API_KEY=sk-xxxxxxxxxxxxx
```

### 2. Create config file

```bash
cp config.example.json ~/.nim-coder/config.json
# Edit ~/.nim-coder/config.json to customize providers, profiles, and agent model routing
```

### 3. Run

```bash
# Interactive mode
npx tsx src/index.ts

# One-shot mode
npx tsx src/index.ts --print "Explain this codebase"

# With specific provider/model
npx tsx src/index.ts -p anthropic -m claude-sonnet-4-5 "Fix the bug in main.ts"

# Resume last session
npx tsx src/index.ts -r last
```

## CLI Options

| Flag | Description |
|------|-------------|
| `-p, --provider <name>` | Provider: anthropic, openai, nim, litellm |
| `-P, --profile <name>` | Profile from config |
| `-m, --model <model>` | Model ID (overrides profile) |
| `-a, --approval <mode>` | Approval mode: safe, all, auto |
| `--auto` | Auto-approve all actions |
| `-r, --resume <id>` | Resume session (or 'last') |
| `-s, --print <text>` | One-shot mode |
| `--no-stream` | Disable streaming |
| `--list-models` | List available models |
| `--max-turns <n>` | Max agent turns (default: 20) |
| `--lang <lang>` | Response language: auto, en, ko |
| `-h, --help` | Show help |

## Slash Commands

| Command | Description |
|---------|-------------|
| `/help` | Show available commands |
| `/clear` | Clear conversation history |
| `/model <id>` | Switch model |
| `/provider <name>` | Switch provider |
| `/plan` | Toggle plan mode (read-only) |
| `/btw <question>` | Side question (not saved to history) |
| `/copy` | Copy last response/code block to clipboard |
| `/undo` | Undo last file change |
| `/diff` | Show files modified this session |
| `/context` | Show context stats |
| `/doctor` | Run diagnostics |
| `/agents` | Show/set agent model mappings |
| `/quit` | Exit |

## Input Prefixes

- `@path` — Attach file content to your message
- `!command` — Run a shell command directly

## Keyboard Shortcuts

- **Esc** — Abort current operation
- **↑/↓** — Navigate input history
- **Ctrl+L** — Clear screen (history preserved)

## Architecture

```
src/
├── index.ts          # CLI entry point
├── config.ts         # Config loading/merging
├── types.ts          # Common internal types
├── prompts.ts        # System prompt assembly
├── llm.ts            # LLM client with retry/fallback
├── agent.ts          # ReAct loop + safety guards
├── subagent.ts       # Sub-agent pool with concurrency control
├── context.ts        # File tree + @file expansion
├── session.ts        # Session save/load
├── fsx.ts            # Atomic writes, newline handling
├── diff.ts           # LCS diff for approvals
├── undo.ts           # Undo stack
├── clipboard.ts      # Clipboard copy
├── commands.ts       # Slash command registry
├── provider/
│   ├── index.ts      # Provider interface + registry
│   ├── openai-compat.ts  # OpenAI/NIM/LiteLLM adapter
│   └── anthropic.ts  # Anthropic adapter
├── tools/
│   ├── index.ts      # Tool registry
│   ├── read_file.ts
│   ├── write_file.ts
│   ├── list_files.ts
│   ├── grep.ts
│   ├── run_command.ts
│   ├── spawn_agent.ts
│   └── think.ts
└── tui/
    └── app.tsx       # Ink TUI
```

## License

MIT