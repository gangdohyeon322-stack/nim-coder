import { existsSync, readFileSync, writeFileSync, readdirSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { InternalMessage, ContentBlock, ImageBlock } from './types.ts';

export interface Session {
  id: string;
  provider: string;
  model: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messages: InternalMessage[];
}

function getSessionsDir(): string {
  return join(homedir(), '.nim-coder', 'sessions');
}

function ensureSessionsDir(): string {
  const dir = getSessionsDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function createSession(provider: string, model: string, cwd: string): Session {
  const id = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  return {
    id,
    provider,
    model,
    cwd,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

/**
 * Strip base64 data from ImageBlocks before serializing to session JSON.
 * Replaces base64 with a filePath marker so --resume can reload from disk.
 */
function stripImageBase64(messages: InternalMessage[]): InternalMessage[] {
  return messages.map((msg) => {
    if (typeof msg.content === 'string') return msg;

    const strippedBlocks = msg.content.map((block): ContentBlock => {
      if (block.type === 'image') {
        // Keep filePath and mediaType, drop base64
        return {
          type: 'image',
          mediaType: block.mediaType,
          base64: '', // Empty — will be reloaded from filePath on resume
          filePath: block.filePath,
        };
      }
      return block;
    });

    return { ...msg, content: strippedBlocks };
  });
}

/**
 * Reload image base64 data from filePath for blocks that have empty base64.
 * Returns the message with images reloaded, or a marker message if file is missing.
 */
function reloadImageBlocks(messages: InternalMessage[]): InternalMessage[] {
  return messages.map((msg) => {
    if (typeof msg.content === 'string') return msg;

    const reloadedBlocks = msg.content.map((block): ContentBlock => {
      if (block.type === 'image' && block.filePath && !block.base64) {
        try {
          if (existsSync(block.filePath)) {
            const buffer = readFileSync(block.filePath);
            return {
              ...block,
              base64: buffer.toString('base64'),
            };
          } else {
            // File missing — return a text marker instead
            return {
              type: 'text',
              text: `[Image file not found: ${block.filePath}. Please re-attach with @image ${block.filePath}]`,
            };
          }
        } catch {
          return {
            type: 'text',
            text: `[Failed to reload image: ${block.filePath}]`,
          };
        }
      }
      return block;
    });

    return { ...msg, content: reloadedBlocks };
  });
}

export function saveSession(session: Session): void {
  const dir = ensureSessionsDir();
  const path = join(dir, `${session.id}.json`);
  const tmpPath = `${path}.tmp-${Date.now()}`;

  session.updatedAt = new Date().toISOString();

  // Strip base64 from images before saving
  const saveData = {
    ...session,
    messages: stripImageBase64(session.messages),
  };

  writeFileSync(tmpPath, JSON.stringify(saveData, null, 2), 'utf-8');
  renameSync(tmpPath, path);
}

export function loadSession(id: string): Session | null {
  const path = join(getSessionsDir(), `${id}.json`);
  if (!existsSync(path)) return null;

  try {
    const raw = readFileSync(path, 'utf-8');
    const session = JSON.parse(raw) as Session;

    // Reload image base64 data from filePath
    session.messages = reloadImageBlocks(session.messages);

    return session;
  } catch {
    console.warn(`⚠ Session "${id}" corrupted, starting fresh.`);
    return null;
  }
}

export function listSessions(): Session[] {
  const dir = getSessionsDir();
  if (!existsSync(dir)) return [];

  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('.tmp'));
  const sessions: Session[] = [];

  for (const file of files) {
    const path = join(dir, file);
    try {
      const raw = readFileSync(path, 'utf-8');
      sessions.push(JSON.parse(raw) as Session);
    } catch {
      // Skip corrupt sessions
    }
  }

  // Sort by updatedAt descending
  sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  return sessions;
}

export function loadLastSession(): Session | null {
  const sessions = listSessions();
  return sessions.length > 0 ? sessions[0] : null;
}

export function deleteSession(id: string): void {
  const path = join(getSessionsDir(), `${id}.json`);
  if (existsSync(path)) {
    unlinkSync(path);
  }
}