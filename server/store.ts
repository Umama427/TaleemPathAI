import fs from 'node:fs';
import path from 'node:path';
import type { SavedAnalysis, StoreSchema, StoredSession, StoredUser } from './types.ts';

/**
 * Storage Abstraction (Local JSON Store -> Pluggable Multi-Tenant DB)
 * -------------------------------------------------------------------
 * Development & single-node demos persist data locally in `.data/taleempath-store.json`
 * (excluded from Git via `.gitignore`, written atomically via temp-file rename with 0600 perms).
 *
 * To scale TaleemPath AI for multi-tenant B2B deployments (e.g., universities or career centers),
 * implement this `StorageAdapter` contract against PostgreSQL, Firestore, or SQLite and swap
 * the module exports below—no Express route or AI agent code needs to change.
 */
export interface StorageAdapter {
  findUserByEmail(email: string): StoredUser | undefined;
  findUserById(id: string): StoredUser | undefined;
  upsertUser(user: StoredUser): void;
  createSessionRecord(session: StoredSession): void;
  findSessionByTokenHash(tokenHash: string): StoredSession | undefined;
  deleteSessionByTokenHash(tokenHash: string): void;
  deleteSessionsForUser(userId: string): void;
  listAnalysesForUser(userId: string): SavedAnalysis[];
  findAnalysisForUser(id: string, userId: string): SavedAnalysis | undefined;
  findRecentMatchingAnalysis(params: {
    userId: string;
    cvText: string;
    targetGoal: string;
    maxAgeMs?: number;
  }): SavedAnalysis | undefined;
  upsertAnalysis(analysis: SavedAnalysis): void;
  patchAnalysisForUser(
    id: string,
    userId: string,
    updater: (current: SavedAnalysis) => SavedAnalysis,
  ): SavedAnalysis | undefined;
  deleteAnalysisForUser(id: string, userId: string): boolean;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'taleempath-store.json');

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function emptyStore(): StoreSchema {
  return {
    users: [],
    sessions: [],
    analyses: [],
  };
}

let cachedStore: StoreSchema | null = null;

function loadStore(): StoreSchema {
  if (cachedStore) return cachedStore;
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    cachedStore = emptyStore();
    return cachedStore;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreSchema>;
    cachedStore = {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      analyses: Array.isArray(parsed.analyses) ? parsed.analyses : [],
    };
    return cachedStore;
  } catch {
    cachedStore = emptyStore();
    return cachedStore;
  }
}

function persistStore(store: StoreSchema): void {
  ensureDataDir();
  const tmpPath = `${STORE_PATH}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
  cachedStore = store;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function findUserByEmail(email: string): StoredUser | undefined {
  const normalized = normalizeEmail(email);
  return loadStore().users.find((u) => u.email === normalized);
}

export function findUserById(id: string): StoredUser | undefined {
  return loadStore().users.find((u) => u.id === id);
}

export function upsertUser(user: StoredUser): void {
  const store = loadStore();
  const idx = store.users.findIndex((u) => u.id === user.id);
  if (idx >= 0) {
    store.users[idx] = user;
  } else {
    store.users.push(user);
  }
  persistStore(store);
}

export function createSessionRecord(session: StoredSession): void {
  const store = loadStore();
  const now = Date.now();
  store.sessions = store.sessions.filter((s) => s.expiresAt > now);
  store.sessions.push(session);
  persistStore(store);
}

export function findSessionByTokenHash(tokenHash: string): StoredSession | undefined {
  const store = loadStore();
  const now = Date.now();
  const session = store.sessions.find((s) => s.tokenHash === tokenHash);
  if (!session || session.expiresAt <= now) {
    if (session) {
      store.sessions = store.sessions.filter((s) => s.expiresAt > now);
      persistStore(store);
    }
    return undefined;
  }
  return session;
}

export function deleteSessionByTokenHash(tokenHash: string): void {
  const store = loadStore();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.tokenHash !== tokenHash);
  if (store.sessions.length !== before) {
    persistStore(store);
  }
}

export function deleteSessionsForUser(userId: string): void {
  const store = loadStore();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.userId !== userId);
  if (store.sessions.length !== before) {
    persistStore(store);
  }
}

export function listAnalysesForUser(userId: string): SavedAnalysis[] {
  return loadStore()
    .analyses.filter((a) => a.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findAnalysisForUser(id: string, userId: string): SavedAnalysis | undefined {
  return loadStore().analyses.find((a) => a.id === id && a.userId === userId);
}

export function findRecentMatchingAnalysis(params: {
  userId: string;
  cvText: string;
  targetGoal: string;
  maxAgeMs?: number;
}): SavedAnalysis | undefined {
  const normalizedGoal = params.targetGoal.trim().toLowerCase();
  const normalizedCv = params.cvText.trim().slice(0, 15000);
  const cutoff = Date.now() - (params.maxAgeMs ?? 6 * 60 * 60 * 1000);

  return loadStore()
    .analyses.filter((a) => a.userId === params.userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .find((a) => {
      const updatedMs = Date.parse(a.updatedAt);
      if (!Number.isFinite(updatedMs) || updatedMs < cutoff) return false;
      return (
        a.targetGoal.trim().toLowerCase() === normalizedGoal &&
        a.cvText.trim() === normalizedCv
      );
    });
}

export function upsertAnalysis(analysis: SavedAnalysis): void {
  const store = loadStore();
  const idx = store.analyses.findIndex((a) => a.id === analysis.id && a.userId === analysis.userId);
  if (idx >= 0) {
    store.analyses[idx] = analysis;
  } else {
    store.analyses.push(analysis);
  }
  persistStore(store);
}

/**
 * Atomically patches a single analysis record in place so concurrent
 * Agent 2 (Roadmap) and Agent 3 (Interview) completions never overwrite each other.
 */
export function patchAnalysisForUser(
  id: string,
  userId: string,
  updater: (current: SavedAnalysis) => SavedAnalysis,
): SavedAnalysis | undefined {
  const store = loadStore();
  const idx = store.analyses.findIndex((a) => a.id === id && a.userId === userId);
  if (idx < 0) return undefined;
  const current = store.analyses[idx];
  const next = updater({ ...current });
  next.updatedAt = new Date().toISOString();
  store.analyses[idx] = next;
  persistStore(store);
  return next;
}

export function deleteAnalysisForUser(id: string, userId: string): boolean {
  const store = loadStore();
  const before = store.analyses.length;
  store.analyses = store.analyses.filter((a) => !(a.id === id && a.userId === userId));
  if (store.analyses.length !== before) {
    persistStore(store);
    return true;
  }
  return false;
}
