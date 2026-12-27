import { existsSync, readFileSync, writeFileSync, readdirSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { InternalMessage } from './types.ts';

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

export function saveSession(session: Session): void {
  const dir = ensureSessionsDir();
  const path = join(dir, `${session.id}.json`);
  const tmpPath = `${path}.tmp-${Date.now()}`;

  session.updatedAt = new Date().toISOString();
  writeFileSync(tmpPath, JSON.stringify(session, null, 2), 'utf-8');
  renameSync(tmpPath, path);
}

export function loadSession(id: string): Session | null {
  const path = join(getSessionsDir(), `${id}.json`);
  if (!existsSync(path)) return null;

  try {
    const raw = readFileSync(path, 'utf-8');
    return JSON.parse(raw) as Session;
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