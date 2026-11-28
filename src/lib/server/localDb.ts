import fs from 'fs';
import path from 'path';
import type { Section, Task, TimeLog, Day, WeeklyPlan, MonthlyPlan, UploadedFile } from '@/types';
import { mergeServerDayRecord } from '@/lib/sync/syncLogic';

export interface LocalAIConversationRecord {
  id: string;
  userId?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface LocalAIMessageRecord {
  id: string;
  conversationId: string;
  timestamp?: number;
  [key: string]: unknown;
}

interface ServerDbData {
  lastServerSeq: number;
  sections: Record<string, Section & { serverSeq: number }>;
  tasks: Record<string, Task & { serverSeq: number }>;
  timeLogs: Record<string, TimeLog & { serverSeq: number }>;
  days: Record<string, Day & { serverSeq: number }>;
  weeklyPlans: Record<string, WeeklyPlan & { serverSeq: number }>;
  monthlyPlans: Record<string, MonthlyPlan & { serverSeq: number }>;
  files?: Record<string, UploadedFile & { serverSeq: number }>;
  aiConversations?: Record<string, LocalAIConversationRecord>;
  aiMessages?: Record<string, LocalAIMessageRecord>;
  freellmConversations?: Record<string, LocalAIConversationRecord>;
  telegramAiChats?: Record<string, { telegramUserId: string }>;
}

function getDataDir(): string {
  return process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
}

function getDbFilePath(): string {
  return path.join(getDataDir(), 'server_db.json');
}

function emptyServerDb(): ServerDbData {
  return {
    lastServerSeq: 0,
    sections: {},
    tasks: {},
    timeLogs: {},
    days: {},
    weeklyPlans: {},
    monthlyPlans: {},
    files: {},
    aiConversations: {},
    aiMessages: {},
    freellmConversations: {},
    telegramAiChats: {},
  };
}

function ensureDataFile(): ServerDbData {
  const dataDir = getDataDir();
  const dbFile = getDbFilePath();
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dataDir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dataDir, { recursive: true });
    }
    if (fs.existsSync(/*turbopackIgnore: true*/ dbFile)) {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ dbFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed.weeklyPlans) parsed.weeklyPlans = {};
      if (!parsed.monthlyPlans) parsed.monthlyPlans = {};
      if (!parsed.files) parsed.files = {};
      if (!parsed.aiConversations) parsed.aiConversations = {};
      if (!parsed.aiMessages) parsed.aiMessages = {};
      if (!parsed.freellmConversations) parsed.freellmConversations = {};
      if (!parsed.telegramAiChats) parsed.telegramAiChats = {};
      return parsed;
    }
  } catch {
    // Fallback to empty memory state
  }

  const initial = emptyServerDb();
  try {
    fs.writeFileSync(dbFile, JSON.stringify(initial, null, 2), 'utf-8');
  } catch {}
  return initial;
}

function saveDb(data: ServerDbData) {
  const dataDir = getDataDir();
  const dbFile = getDbFilePath();
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dataDir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dataDir, { recursive: true });
    }
    fs.writeFileSync(/*turbopackIgnore: true*/ dbFile, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to persist server_db.json to disk (e.g. read-only serverless environment):', err);
  }
}

// In-memory cache to ensure speed and handle environments where disk writes might be restricted
let memoryDb: ServerDbData | null = null;
let loadedDbPath: string | null = null;

function getDb(): ServerDbData {
  const currentPath = getDbFilePath();
  if (!memoryDb || loadedDbPath !== currentPath) {
    memoryDb = ensureDataFile();
    loadedDbPath = currentPath;
  }
  return memoryDb;
}

/**
 * Server batch synchronization for local server storage (fallback when Neon Postgres is not connected)
 * Uses deterministic sequence and "newest updatedAt wins" conflict resolution.
 */
export async function syncBatchLocal(incoming: {
  sections: Section[];
  tasks: Task[];
  timeLogs: TimeLog[];
  days: Day[];
  weeklyPlans?: WeeklyPlan[];
  monthlyPlans?: MonthlyPlan[];
  lastServerSeq: number;
}) {
  const db = getDb();
  let currentSeq = db.lastServerSeq;

  const ack = {
    sections: [] as string[],
    tasks: [] as string[],
    timeLogs: [] as string[],
    days: [] as string[],
    weeklyPlans: [] as string[],
    monthlyPlans: [] as string[],
  };

  // 1. Process Sections
  for (const s of incoming.sections) {
    const existing = db.sections[s.id];
    if (!existing || s.updatedAt >= existing.updatedAt) {
      currentSeq += 1;
      db.sections[s.id] = { ...s, serverSeq: currentSeq };
    }
    ack.sections.push(s.id);
  }

  // 2. Process Tasks
  for (const t of incoming.tasks) {
    const existing = db.tasks[t.id];
    if (!existing || t.updatedAt >= existing.updatedAt) {
      currentSeq += 1;
      db.tasks[t.id] = { ...t, serverSeq: currentSeq };
    }
    ack.tasks.push(t.id);
  }

  // 3. Process TimeLogs
  for (const tl of incoming.timeLogs) {
    const existing = db.timeLogs[tl.id];
    if (!existing || tl.updatedAt >= existing.updatedAt) {
      currentSeq += 1;
      db.timeLogs[tl.id] = { ...tl, serverSeq: currentSeq };
    }
    ack.timeLogs.push(tl.id);
  }

  // 4. Process Days (conflict-safe merge so disjoint domains like notes & diary never overwrite each other)
  for (const d of incoming.days) {
    const existing = db.days[d.id];
    const mergedDay = mergeServerDayRecord(existing, d);
    if (
      !existing ||
      d.updatedAt >= existing.updatedAt ||
      JSON.stringify(mergedDay.sheetData || {}) !== JSON.stringify(existing.sheetData || {})
    ) {
      currentSeq += 1;
      db.days[d.id] = { ...mergedDay, serverSeq: currentSeq };
    }
    ack.days.push(d.id);
  }

  // 5. Process Weekly Plans
  if (incoming.weeklyPlans) {
    for (const w of incoming.weeklyPlans) {
      const existing = db.weeklyPlans[w.id];
      if (!existing || w.updatedAt >= existing.updatedAt) {
        currentSeq += 1;
        db.weeklyPlans[w.id] = { ...w, serverSeq: currentSeq };
      }
      ack.weeklyPlans.push(w.id);
    }
  }

  // 6. Process Monthly Plans
  if (incoming.monthlyPlans) {
    for (const m of incoming.monthlyPlans) {
      const existing = db.monthlyPlans[m.id];
      if (!existing || m.updatedAt >= existing.updatedAt) {
        currentSeq += 1;
        db.monthlyPlans[m.id] = { ...m, serverSeq: currentSeq };
      }
      ack.monthlyPlans.push(m.id);
    }
  }

  db.lastServerSeq = currentSeq;
  saveDb(db);

  // 7. Gather all server changes that have serverSeq > clientSeq
  const clientSeq = incoming.lastServerSeq || 0;

  const changedSections = Object.values(db.sections).filter(s => (s.serverSeq || 0) > clientSeq);
  const changedTasks = Object.values(db.tasks).filter(t => (t.serverSeq || 0) > clientSeq);
  const changedTimeLogs = Object.values(db.timeLogs).filter(tl => (tl.serverSeq || 0) > clientSeq);
  const changedDays = Object.values(db.days).filter(d => (d.serverSeq || 0) > clientSeq);
  const changedWeeklyPlans = Object.values(db.weeklyPlans).filter(w => (w.serverSeq || 0) > clientSeq);
  const changedMonthlyPlans = Object.values(db.monthlyPlans).filter(m => (m.serverSeq || 0) > clientSeq);

  return {
    currentServerSeq: currentSeq,
    ack,
    serverChanges: {
      sections: changedSections,
      tasks: changedTasks,
      timeLogs: changedTimeLogs,
      days: changedDays,
      weeklyPlans: changedWeeklyPlans,
      monthlyPlans: changedMonthlyPlans,
    },
  };
}

/**
 * Retrieve all sections stored in the local server DB
 */
export function getLocalSections(): Section[] {
  const db = getDb();
  return Object.values(db.sections).filter(s => !s.deleted);
}

/**
 * Retrieve tasks stored in the local server DB
 */
export function getLocalTasks(date?: string): Task[] {
  const db = getDb();
  let list = Object.values(db.tasks).filter(t => !t.deleted);
  if (date) {
    list = list.filter(t => t.date === date);
  }
  return list;
}

/**
 * Save or update a single task directly in the local server DB
 */
export function saveLocalTask(task: Task): Task & { serverSeq: number } {
  const db = getDb();
  db.lastServerSeq += 1;
  const saved = {
    ...task,
    serverSeq: db.lastServerSeq,
    updatedAt: task.updatedAt || Date.now(),
  };
  db.tasks[task.id] = saved;
  saveDb(db);
  return saved;
}

/**
 * Delete a single task directly in the local server DB (soft delete)
 */
export function deleteLocalTask(taskId: string): boolean {
  const db = getDb();
  const existing = db.tasks[taskId];
  if (!existing) return false;
  db.lastServerSeq += 1;
  db.tasks[taskId] = {
    ...existing,
    deleted: true,
    updatedAt: Date.now(),
    serverSeq: db.lastServerSeq,
  };
  saveDb(db);
  return true;
}

/**
 * Retrieve a specific Day record from local DB
 */
export function getLocalDay(date: string): Day | null {
  const db = getDb();
  const day = db.days[date];
  if (!day || day.deleted) return null;
  return day;
}

/**
 * Direct accessor to local server DB state
 */
export function getLocalDb(): ServerDbData {
  return getDb();
}

/**
 * Retrieve uploaded files from local DB (filtered by userId and resourceType)
 */
export function getLocalFiles(filter?: { userId?: string; resourceType?: string }): UploadedFile[] {
  const db = getDb();
  if (!db.files) return [];
  let list = Object.values(db.files).filter(f => !f.deleted);
  if (filter?.userId && filter.userId !== 'owner') {
    list = list.filter(f => f.userId === filter.userId);
  }
  if (filter?.resourceType) {
    list = list.filter(f => f.resourceType === filter.resourceType);
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Retrieve a single file by internal ID
 */
export function getLocalFileById(fileId: string): UploadedFile | null {
  const db = getDb();
  if (!db.files) return null;
  const file = db.files[fileId];
  if (!file || file.deleted) return null;
  return file;
}

/**
 * Retrieve a single file by Cloudinary publicId
 */
export function getLocalFileByPublicId(publicId: string): UploadedFile | null {
  const db = getDb();
  if (!db.files) return null;
  const file = Object.values(db.files).find(f => f.publicId === publicId && !f.deleted);
  return file || null;
}

/**
 * Retrieve a single file by idempotency operationId
 */
export function getLocalFileByOperationId(userId: string, operationId: string): UploadedFile | null {
  const db = getDb();
  if (!db.files || !operationId) return null;
  const file = Object.values(db.files).find(
    f => !f.deleted && f.operationId === operationId && (f.userId === userId || !f.userId)
  );
  return file || null;
}

/**
 * Save or update file metadata in local DB (idempotent when operationId matches)
 */
export function saveLocalFile(file: UploadedFile): UploadedFile & { serverSeq: number } {
  const db = getDb();
  if (!db.files) db.files = {};
  if (file.operationId) {
    const existing = Object.values(db.files).find(
      f => !f.deleted && f.operationId === file.operationId && f.userId === (file.userId || 'owner')
    );
    if (existing) {
      return existing;
    }
  }
  db.lastServerSeq += 1;
  const saved = {
    ...file,
    serverSeq: db.lastServerSeq,
    updatedAt: file.updatedAt || Date.now(),
  };
  db.files[file.id] = saved;
  saveDb(db);
  return saved;
}

/**
 * Soft delete file metadata in local DB
 */
export function deleteLocalFile(fileId: string): boolean {
  const db = getDb();
  if (!db.files) return false;
  const existing = db.files[fileId];
  if (!existing) return false;
  db.lastServerSeq += 1;
  db.files[fileId] = {
    ...existing,
    deleted: true,
    updatedAt: Date.now(),
    serverSeq: db.lastServerSeq,
  };
  saveDb(db);
  return true;
}

// ── AI Conversation & Message Persistence ──

export function getAIConversationsLocal(userId: string = 'owner'): LocalAIConversationRecord[] {
  const db = getDb();
  if (!db.aiConversations) db.aiConversations = {};
  return Object.values(db.aiConversations)
    .filter(c => !c.userId || c.userId === userId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function saveAIConversationLocal(conv: LocalAIConversationRecord): LocalAIConversationRecord {
  const db = getDb();
  if (!db.aiConversations) db.aiConversations = {};
  db.aiConversations[conv.id] = { ...conv, updatedAt: conv.updatedAt || Date.now() };
  saveDb(db);
  return db.aiConversations[conv.id];
}

export function deleteAIConversationLocal(id: string) {
  const db = getDb();
  if (db.aiConversations && db.aiConversations[id]) {
    delete db.aiConversations[id];
  }
  if (db.aiMessages) {
    for (const msgId of Object.keys(db.aiMessages)) {
      if (db.aiMessages[msgId].conversationId === id) {
        delete db.aiMessages[msgId];
      }
    }
  }
  saveDb(db);
  return true;
}

export function getAIMessagesLocal(conversationId: string): LocalAIMessageRecord[] {
  const db = getDb();
  if (!db.aiMessages) db.aiMessages = {};
  return Object.values(db.aiMessages)
    .filter(m => m.conversationId === conversationId)
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

export function saveAIMessageLocal(msg: LocalAIMessageRecord): LocalAIMessageRecord {
  const db = getDb();
  if (!db.aiMessages) db.aiMessages = {};
  db.aiMessages[msg.id] = msg;
  if (db.aiConversations && db.aiConversations[msg.conversationId]) {
    db.aiConversations[msg.conversationId].updatedAt = msg.timestamp || Date.now();
  }
  saveDb(db);
  return msg;
}

export function getFreeLLMConversationsLocal(): LocalAIConversationRecord[] {
  const db = getDb();
  if (!db.freellmConversations) db.freellmConversations = {};
  return Object.values(db.freellmConversations)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function saveFreeLLMConversationLocal(conv: LocalAIConversationRecord): LocalAIConversationRecord {
  const db = getDb();
  if (!db.freellmConversations) db.freellmConversations = {};
  db.freellmConversations[conv.id] = { ...conv, updatedAt: conv.updatedAt || Date.now() };
  saveDb(db);
  return db.freellmConversations[conv.id];
}

export function deleteFreeLLMConversationLocal(id: string) {
  const db = getDb();
  if (db.freellmConversations && db.freellmConversations[id]) {
    delete db.freellmConversations[id];
    saveDb(db);
  }
  return true;
}

export function getTelegramAiChatLocal(telegramUserId: string): unknown {
  const db = getDb();
  if (!db.telegramAiChats) db.telegramAiChats = {};
  return db.telegramAiChats[telegramUserId] || null;
}

export function saveTelegramAiChatLocal<T extends { telegramUserId: string }>(state: T): T {
  const db = getDb();
  if (!db.telegramAiChats) db.telegramAiChats = {};
  db.telegramAiChats[state.telegramUserId] = state;
  saveDb(db);
  return state;
}


