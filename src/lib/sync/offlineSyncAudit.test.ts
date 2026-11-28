import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookRecord } from '@/lib/books/types';
import type { Day, OfflineMediaItem, Section, SyncOperation, Task, TimeLog, WeeklyPlan, MonthlyPlan, LocalBookTombstone } from '@/types';
import {
  mergeServerDayRecord,
  mergeServerChanges,
  resolveRecordConflict,
} from './syncLogic';

/**
 * In-memory backing store simulating IndexedDB (`NightPlannerDB`) so we can
 * accurately simulate offline edits, browser restarts, partial failures,
 * in-flight mutation races, and multi-device convergence.
 */
interface BackingDbState {
  sections: Map<string, Section>;
  tasks: Map<string, Task>;
  timeLogs: Map<string, TimeLog>;
  days: Map<string, Day>;
  weeklyPlans: Map<string, WeeklyPlan>;
  monthlyPlans: Map<string, MonthlyPlan>;
  books: Map<string, BookRecord>;
  bookTombstones: Map<string, LocalBookTombstone>;
  offlineMedia: Map<string, OfflineMediaItem>;
  syncOps: Map<string, SyncOperation>;
  meta: Map<string, any>;
}

function createEmptyBackingState(): BackingDbState {
  return {
    sections: new Map(),
    tasks: new Map(),
    timeLogs: new Map(),
    days: new Map(),
    weeklyPlans: new Map(),
    monthlyPlans: new Map(),
    books: new Map(),
    bookTombstones: new Map(),
    offlineMedia: new Map(),
    syncOps: new Map(),
    meta: new Map(),
  };
}

function serializeBackingState(state: BackingDbState): string {
  const toEntries = (m: Map<string, any>) => Array.from(m.entries());
  return JSON.stringify({
    sections: toEntries(state.sections),
    tasks: toEntries(state.tasks),
    timeLogs: toEntries(state.timeLogs),
    days: toEntries(state.days),
    weeklyPlans: toEntries(state.weeklyPlans),
    monthlyPlans: toEntries(state.monthlyPlans),
    books: toEntries(state.books),
    bookTombstones: toEntries(state.bookTombstones),
    offlineMedia: toEntries(state.offlineMedia),
    syncOps: toEntries(state.syncOps),
    meta: toEntries(state.meta),
  });
}

function hydrateBackingState(raw: string): BackingDbState {
  const parsed = JSON.parse(raw);
  return {
    sections: new Map(parsed.sections),
    tasks: new Map(parsed.tasks),
    timeLogs: new Map(parsed.timeLogs),
    days: new Map(parsed.days),
    weeklyPlans: new Map(parsed.weeklyPlans),
    monthlyPlans: new Map(parsed.monthlyPlans),
    books: new Map(parsed.books),
    bookTombstones: new Map(parsed.bookTombstones),
    offlineMedia: new Map(parsed.offlineMedia),
    syncOps: new Map(parsed.syncOps),
    meta: new Map(parsed.meta),
  };
}

function makeTableWrapper<T extends Record<string, any>>(getMap: () => Map<string, T>) {
  const buildChain = (items: T[]) => ({
    toArray: async () => items.map(item => structuredClone(item)),
    count: async () => items.length,
    sortBy: async (field: string) =>
      [...items].sort((a, b) => Number(a[field] || 0) - Number(b[field] || 0)).map(item => structuredClone(item)),
  });

  return {
    get: async (id: string) => {
      const val = getMap().get(id);
      return val ? structuredClone(val) : undefined;
    },
    put: async (val: T) => {
      const key = val.id ?? val.key;
      getMap().set(key, structuredClone(val));
      return key;
    },
    update: async (id: string, changes: Partial<T>) => {
      const existing = getMap().get(id);
      if (!existing) return 0;
      getMap().set(id, structuredClone({ ...existing, ...changes }));
      return 1;
    },
    delete: async (id: string) => {
      getMap().delete(id);
    },
    toArray: async () => Array.from(getMap().values()).map(v => structuredClone(v)),
    count: async () => getMap().size,
    filter: (pred: (item: T) => boolean) => buildChain(Array.from(getMap().values()).filter(pred)),
    where: (field: string) => ({
      equals: (val: any) => buildChain(Array.from(getMap().values()).filter(item => item[field] === val)),
      anyOf: (vals: any[]) => buildChain(Array.from(getMap().values()).filter(item => vals.includes(item[field]))),
    }),
    orderBy: (field: string) => ({
      reverse: () => ({
        toArray: async () =>
          Array.from(getMap().values())
            .sort((a, b) => Number(b[field] || 0) - Number(a[field] || 0))
            .map(v => structuredClone(v)),
      }),
    }),
  };
}

let activeState: BackingDbState = createEmptyBackingState();
let cloudinaryUploadCount = 0;

const fakeDb = {
  sections: makeTableWrapper(() => activeState.sections),
  tasks: makeTableWrapper(() => activeState.tasks),
  timeLogs: makeTableWrapper(() => activeState.timeLogs),
  days: makeTableWrapper(() => activeState.days),
  weeklyPlans: makeTableWrapper(() => activeState.weeklyPlans),
  monthlyPlans: makeTableWrapper(() => activeState.monthlyPlans),
  books: makeTableWrapper(() => activeState.books),
  bookTombstones: makeTableWrapper(() => activeState.bookTombstones),
  offlineMedia: makeTableWrapper(() => activeState.offlineMedia),
  syncOps: makeTableWrapper(() => activeState.syncOps),
  meta: makeTableWrapper(() => activeState.meta),
  transaction: async (_mode: string, _tables: any, fn: () => Promise<any>) => await fn(),
};

vi.mock('@/lib/db', () => {
  return {
    db: fakeDb,
    getUnsyncedChanges: async () => {
      const [sections, tasks, timeLogs, days, weeklyPlans, monthlyPlans] = await Promise.all([
        fakeDb.sections.filter(s => s.synced === 0).toArray(),
        fakeDb.tasks.filter(t => t.synced === 0).toArray(),
        fakeDb.timeLogs.filter(tl => tl.synced === 0).toArray(),
        fakeDb.days.filter(d => d.synced === 0).toArray(),
        fakeDb.weeklyPlans.filter(w => w.synced === 0).toArray(),
        fakeDb.monthlyPlans.filter(m => m.synced === 0).toArray(),
      ]);
      return { sections, tasks, timeLogs, days, weeklyPlans, monthlyPlans };
    },
    getUnsyncedCount: async () => {
      const [sections, tasks, timeLogs, days, weeklyPlans, monthlyPlans, media, ops] = await Promise.all([
        fakeDb.sections.filter(s => s.synced === 0).count(),
        fakeDb.tasks.filter(t => t.synced === 0).count(),
        fakeDb.timeLogs.filter(tl => tl.synced === 0).count(),
        fakeDb.days.filter(d => d.synced === 0).count(),
        fakeDb.weeklyPlans.filter(w => w.synced === 0).count(),
        fakeDb.monthlyPlans.filter(m => m.synced === 0).count(),
        fakeDb.offlineMedia.where('status').anyOf(['pending', 'uploading', 'failed']).count(),
        fakeDb.syncOps.where('status').anyOf(['pending', 'processing', 'failed']).count(),
      ]);
      return sections + tasks + timeLogs + days + weeklyPlans + monthlyPlans + media + ops;
    },
    getLastServerSeq: async () => Number(activeState.meta.get('lastServerSeq')?.value || 0),
    setLastServerSeq: async (seq: number) => {
      activeState.meta.set('lastServerSeq', { key: 'lastServerSeq', value: seq });
    },
    getLastSyncedTime: async () => activeState.meta.get('lastSyncedAt')?.value ?? null,
    setLastSyncedTime: async (ts: number) => {
      activeState.meta.set('lastSyncedAt', { key: 'lastSyncedAt', value: ts });
    },
    enqueueSyncOperation: async (
      kind: SyncOperation['kind'],
      entityId: string,
      payload: any,
      operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    ) => {
      const now = Date.now();
      const existingOps = Array.from(activeState.syncOps.values()).filter(o => o.entityId === entityId);
      if (kind === 'book_delete') {
        for (const op of existingOps) {
          if (op.kind === 'book_update') activeState.syncOps.delete(op.id);
          else if (op.kind === 'book_delete') return op;
        }
      } else if (kind === 'book_update') {
        const prevUpd = existingOps.find(o => o.kind === 'book_update' && o.status !== 'processing');
        if (prevUpd) {
          const merged = { ...prevUpd, payload: { ...prevUpd.payload, ...payload }, status: 'pending' as const, updatedAt: now };
          activeState.syncOps.set(merged.id, merged);
          return merged;
        }
      }
      const op: SyncOperation = {
        id: operationId,
        operationId,
        kind,
        entityId,
        payload,
        status: 'pending',
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      activeState.syncOps.set(op.id, op);
      return op;
    },
  };
});

vi.mock('@/lib/server/auth', () => ({
  getSessionUser: vi.fn().mockResolvedValue({ userId: 'owner' }),
  verifySession: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/lib/server/cloudinary', () => ({
  isCloudinaryConfigured: () => true,
  validateFile: ({ name, type, size }: { name: string; type: string; size: number }) => ({
    valid: size > 0,
    resourceType: type.startsWith('image/') ? 'image' : 'raw',
    format: name.split('.').pop() || 'jpg',
  }),
  uploadBufferToCloudinary: vi.fn(async (_buf: Buffer, opts: any) => {
    cloudinaryUploadCount += 1;
    const slug = `${opts.folder || 'samsspace/diary'}/photo-${cloudinaryUploadCount}`;
    return {
      public_id: slug,
      secure_url: `https://res.cloudinary.com/demo/image/upload/v${cloudinaryUploadCount}/${slug}.jpg`,
      format: 'jpg',
      bytes: _buf.byteLength,
      width: 800,
      height: 600,
    };
  }),
  deleteFromCloudinary: vi.fn().mockResolvedValue({ result: 'ok' }),
}));

vi.mock('./socketClient', () => ({
  getSocket: () => null,
  notifySyncUpdate: vi.fn(),
  refreshSocketAuthorization: vi.fn(),
  disconnectSocket: vi.fn(),
}));

describe('Offline-First Synchronization, Storage & Cross-Device Consistency Audit', () => {
  let tempBookDir = '';
  const serverDbFile = path.join(process.cwd(), '.data', 'server_db.json');
  let originalServerDbBackup: string | null = null;
  let originalBookDataDirEnv: string | undefined;
  let originalDatabaseUrlEnv: string | undefined;
  let booksService: typeof import('@/lib/server/books');
  let booksCollectionRoute: typeof import('@/app/api/books/route');
  let bookItemRoute: typeof import('@/app/api/books/[id]/route');
  let filesRoute: typeof import('@/app/api/files/route');
  let fileItemRoute: typeof import('@/app/api/files/[id]/route');
  let syncRoute: typeof import('@/app/api/sync/route');
  let syncEngineModule: typeof import('./syncEngine');
  let localDbModule: typeof import('@/lib/server/localDb');

  beforeAll(async () => {
    originalBookDataDirEnv = process.env.BOOK_DATA_DIR;
    originalDatabaseUrlEnv = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    tempBookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-sync-audit-'));
    process.env.BOOK_DATA_DIR = tempBookDir;

    if (fs.existsSync(serverDbFile)) {
      originalServerDbBackup = fs.readFileSync(serverDbFile, 'utf8');
    }

    vi.resetModules();
    booksService = await import('@/lib/server/books');
    booksCollectionRoute = await import('@/app/api/books/route');
    bookItemRoute = await import('@/app/api/books/[id]/route');
    filesRoute = await import('@/app/api/files/route');
    fileItemRoute = await import('@/app/api/files/[id]/route');
    syncRoute = await import('@/app/api/sync/route');
    syncEngineModule = await import('./syncEngine');
    localDbModule = await import('@/lib/server/localDb');
  });

  afterAll(() => {
    fs.rmSync(tempBookDir, { recursive: true, force: true });
    if (originalBookDataDirEnv === undefined) delete process.env.BOOK_DATA_DIR;
    else process.env.BOOK_DATA_DIR = originalBookDataDirEnv;

    if (originalDatabaseUrlEnv === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrlEnv;

    if (originalServerDbBackup !== null) {
      fs.writeFileSync(serverDbFile, originalServerDbBackup, 'utf8');
    } else if (fs.existsSync(serverDbFile)) {
      fs.rmSync(serverDbFile, { force: true });
    }
  });

  let onlineFlag = true;
  let customFetchHook: ((url: string, init?: RequestInit) => Promise<Response | null>) | null = null;

  beforeEach(() => {
    activeState = createEmptyBackingState();
    cloudinaryUploadCount = 0;
    onlineFlag = true;
    customFetchHook = null;

    // Reset local server_db cleanly for deterministic cross-device tests
    const serverDb = localDbModule.getLocalDb();
    serverDb.lastServerSeq = 0;
    serverDb.sections = {};
    serverDb.tasks = {};
    serverDb.timeLogs = {};
    serverDb.days = {};
    serverDb.weeklyPlans = {};
    serverDb.monthlyPlans = {};
    serverDb.files = {};

    (globalThis as any).window = globalThis;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        get onLine() {
          return onlineFlag;
        },
      },
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (k === 'np_session_token' ? 'test-token' : null),
        setItem: () => {},
        removeItem: () => {},
      },
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (k === 'np_session_token' ? 'test-token' : null),
        setItem: () => {},
        removeItem: () => {},
      },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (!onlineFlag) {
        throw new TypeError('Failed to fetch (offline)');
      }

      if (customFetchHook) {
        const hooked = await customFetchHook(url, init);
        if (hooked) return hooked;
      }

      if (url === '/api/files' && init?.method === 'POST') {
        const req = {
          headers: new Headers(init.headers),
          formData: async () => init.body as FormData,
        } as any;
        return await filesRoute.POST(req);
      }

      if (url.startsWith('/api/files/') && init?.method === 'DELETE') {
        const parsedUrl = new URL(url, 'http://localhost');
        const id = decodeURIComponent(parsedUrl.pathname.split('/').pop() || '');
        const req = new Request(parsedUrl.toString(), { method: 'DELETE' }) as any;
        return await fileItemRoute.DELETE(req, { params: Promise.resolve({ id }) });
      }

      if (url === '/api/sync' && init?.method === 'POST') {
        const req = new Request('http://localhost/api/sync', {
          method: 'POST',
          headers: init.headers,
          body: init.body,
        }) as any;
        return await syncRoute.POST(req);
      }

      if (url.startsWith('/api/books') && (!init?.method || init.method === 'GET')) {
        const req = new Request(`http://localhost${url}`, { method: 'GET' });
        return await booksCollectionRoute.GET(req);
      }

      if (url.startsWith('/api/books/') && init?.method === 'PATCH') {
        const id = decodeURIComponent(url.replace('/api/books/', ''));
        const req = new Request(`http://localhost${url}`, {
          method: 'PATCH',
          headers: init.headers,
          body: init.body,
        });
        return await bookItemRoute.PATCH(req, { params: Promise.resolve({ id }) });
      }

      if (url.startsWith('/api/books/') && init?.method === 'DELETE') {
        const id = decodeURIComponent(url.replace('/api/books/', ''));
        const req = new Request(`http://localhost${url}`, { method: 'DELETE' });
        return await bookItemRoute.DELETE(req, { params: Promise.resolve({ id }) });
      }

      throw new Error(`Unhandled fetch in test: ${init?.method || 'GET'} ${url}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Scenario 1 & 2: Mobile offline multi-photo diary entry uploads in order on reconnect and converges with PC without wiping sibling fields', async () => {
    // PC previously created a quick note for 2026-11-25 and synced it online
    await localDbModule.syncBatchLocal({
      lastServerSeq: 0,
      sections: [],
      tasks: [],
      timeLogs: [],
      days: [
        {
          id: '2026-11-25',
          date: '2026-11-25',
          freeHours: 8,
          review: { worked: '', blocked: '', change: '' },
          sheetData: { notes: 'PC Focus Note', notesUpdatedAt: 1000 },
          updatedAt: 1000,
          deleted: false,
          isSample: false,
        },
      ],
    });

    // Mobile goes OFFLINE, creates a diary entry with 2 staged photos
    onlineFlag = false;
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const dataUrl = `data:image/png;base64,${tinyPngB64}`;

    await fakeDb.offlineMedia.put({
      id: 'media-1',
      operationId: 'op-diary-photo-1',
      targetType: 'diary_photo',
      targetDate: '2026-11-25',
      filename: 'sunset.png',
      mimeType: 'image/png',
      dataUrl,
      fileSize: dataUrl.length,
      status: 'pending',
      attempts: 0,
      createdAt: 1100,
      updatedAt: 1100,
    });
    await fakeDb.offlineMedia.put({
      id: 'media-2',
      operationId: 'op-diary-photo-2',
      targetType: 'diary_photo',
      targetDate: '2026-11-25',
      filename: 'desk.png',
      mimeType: 'image/png',
      dataUrl,
      fileSize: dataUrl.length,
      status: 'pending',
      attempts: 0,
      createdAt: 1110,
      updatedAt: 1110,
    });

    await fakeDb.days.put({
      id: '2026-11-25',
      date: '2026-11-25',
      freeHours: 8,
      review: { worked: '', blocked: '', change: '' },
      sheetData: {
        diary: {
          date: '2026-11-25',
          text: 'Offline mobile reflection with two photos',
          textUpdatedAt: 1200,
          photos: [
            { id: 'media-1', operationId: 'op-diary-photo-1', url: 'offline-media://media-1', filename: 'sunset.png', uploadedAt: 1100, pending: true },
            { id: 'media-2', operationId: 'op-diary-photo-2', url: 'offline-media://media-2', filename: 'desk.png', uploadedAt: 1110, pending: true },
          ],
          createdAt: 1100,
          updatedAt: 1200,
        },
      },
      updatedAt: 1200,
      deleted: false,
      isSample: false,
      synced: 0,
    });

    // Trigger sync while offline: pending media & day remain intact!
    await syncEngineModule.syncEngine.triggerSync();
    expect(cloudinaryUploadCount).toBe(0);
    expect((await fakeDb.offlineMedia.toArray()).length).toBe(2);
    expect((await fakeDb.days.get('2026-11-25'))?.synced).toBe(0);

    // Mobile reconnects: ordered execution uploads photos first -> rewrites URLs -> syncs Day -> merges PC's note
    onlineFlag = true;
    await syncEngineModule.syncEngine.triggerSync();

    expect(cloudinaryUploadCount).toBe(2);
    // Offline media queue cleaned ONLY after Day confirmation!
    expect((await fakeDb.offlineMedia.toArray()).length).toBe(0);

    const mobileDayAfter = await fakeDb.days.get('2026-11-25');
    expect(mobileDayAfter?.sheetData?.notes).toBe('PC Focus Note');
    expect(mobileDayAfter?.sheetData?.diary?.text).toBe('Offline mobile reflection with two photos');
    expect(mobileDayAfter?.sheetData?.diary?.photos).toHaveLength(2);
    expect(mobileDayAfter?.sheetData?.diary?.photos.every(p => p.url.startsWith('https://res.cloudinary.com/') && !p.pending)).toBe(true);

    // PC pulls updates from server via /api/sync and verifies both Diary photos + Notes exist intact
    const pcPullRes = await syncRoute.POST(
      new Request('http://localhost/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lastServerSeq: 0,
          sections: [],
          tasks: [],
          timeLogs: [],
          days: [],
        }),
      }) as any
    );
    const pcPullJson = await pcPullRes.json();
    const pcDay = pcPullJson.serverChanges.days.find((d: Day) => d.id === '2026-11-25');
    expect(pcDay).toBeDefined();
    expect(pcDay.sheetData.notes).toBe('PC Focus Note');
    expect(pcDay.sheetData.diary.text).toBe('Offline mobile reflection with two photos');
    expect(pcDay.sheetData.diary.photos).toHaveLength(2);
    expect(pcDay.sheetData.diary.photos.map((p: any) => p.filename)).toEqual(['sunset.png', 'desk.png']);
  });

  it('Scenario 3 & 4: Finished book deleted offline stays deleted permanently across refresh & automation races, and offline reading progress syncs', async () => {
    const finishedBook: BookRecord = {
      id: 'book-finished-1',
      userId: 'owner',
      title: 'Atomic Habits',
      author: 'James Clear',
      metadata: '',
      originalFilename: 'atomic.pdf',
      storedFilename: 'book-finished-1.pdf',
      fileSize: 1200,
      startPage: 1,
      endPage: 50,
      currentPage: 51, // Finished book (endPage + 1)
      startDate: '2026-11-01',
      durationDays: 10,
      studyMinutes: 30,
      postingTime: '08:00',
      timezone: 'Africa/Addis_Ababa',
      status: 'ready',
      extractionStatus: 'completed',
      extractionMessage: 'Completed',
      automationStatus: 'ready',
      createdAt: 1000,
      updatedAt: 2000,
    };
    const activeBook: BookRecord = {
      ...finishedBook,
      id: 'book-active-2',
      title: 'Deep Work',
      storedFilename: 'book-active-2.pdf',
      currentPage: 10,
      status: 'ready',
    };

    await booksService.saveBook(finishedBook, new Uint8Array([37, 80, 68, 70, 45]));
    await booksService.saveBook(activeBook, new Uint8Array([37, 80, 68, 70, 45]));

    // Updating metadata of a finished book works (regression check for currentPage <= endPage + 1)
    const patchFinishedRes = await bookItemRoute.PATCH(
      new Request('http://localhost/api/books/book-finished-1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Atomic Habits (Revised)' }),
      }),
      { params: Promise.resolve({ id: 'book-finished-1' }) }
    );
    expect(patchFinishedRes.status).toBe(200);

    // Offline actions: update reading progress on activeBook & delete finishedBook
    onlineFlag = false;
    await fakeDb.books.put(finishedBook);
    await fakeDb.books.put(activeBook);

    // Update currentPage to 28 offline
    await fakeDb.books.put({ ...activeBook, currentPage: 28, updatedAt: 3000 });
    await activeState.syncOps.set('op-prog-1', {
      id: 'op-prog-1',
      operationId: 'op-prog-1',
      kind: 'book_update',
      entityId: activeBook.id,
      payload: { currentPage: 28 },
      status: 'pending',
      attempts: 0,
      createdAt: 3000,
      updatedAt: 3000,
    });

    // Delete finished book offline
    await fakeDb.bookTombstones.put({ id: finishedBook.id, deletedAt: 3100 });
    await fakeDb.books.delete(finishedBook.id);
    await activeState.syncOps.set('op-del-1', {
      id: 'op-del-1',
      operationId: 'op-del-1',
      kind: 'book_delete',
      entityId: finishedBook.id,
      payload: { deletedAt: 3100 },
      status: 'pending',
      attempts: 0,
      createdAt: 3100,
      updatedAt: 3100,
    });

    // Come online and trigger sync -> executes book_update & book_delete FIFO
    onlineFlag = true;
    await syncEngineModule.syncEngine.triggerSync();

    // Verify server deleted finishedBook + wrote tombstone, and updated activeBook progress to 28
    expect(await booksService.isBookDeleted('owner', finishedBook.id)).toBe(true);
    expect(await booksService.getBook('owner', finishedBook.id)).toBeNull();
    const updatedActive = await booksService.getBook('owner', activeBook.id);
    expect(updatedActive?.currentPage).toBe(28);

    // Race simulation: background extraction/automation attempts updateBook on tombstoned finishedBook
    await booksService.updateBook({ ...finishedBook, automationStatus: 'ready', currentPage: 51 });
    expect(await booksService.getBook('owner', finishedBook.id)).toBeNull();

    // Refresh / second device GET /api/books confirms finishedBook is excluded & present in deletedBookIds
    const listRes = await booksCollectionRoute.GET(new Request('http://localhost/api/books'));
    const listData = await listRes.json();
    expect(listData.books.map((b: BookRecord) => b.id)).toEqual([activeBook.id]);
    expect(listData.deletedBookIds).toContain(finishedBook.id);

    // Idempotent duplicate DELETE succeeds cleanly with alreadyDeleted: true
    const dupDelRes = await bookItemRoute.DELETE(
      new Request('http://localhost/api/books/book-finished-1', { method: 'DELETE' }),
      { params: Promise.resolve({ id: finishedBook.id }) }
    );
    expect(dupDelRes.status).toBe(200);
    expect((await dupDelRes.json()).alreadyDeleted).toBe(true);
  });

  it('Scenario 5: Browser close and reopen preserves unsynced local queue & pushes safely on startup', async () => {
    onlineFlag = false;
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const dataUrl = `data:image/png;base64,${tinyPngB64}`;

    await fakeDb.offlineMedia.put({
      id: 'media-restart',
      operationId: 'op-photo-restart',
      targetType: 'diary_photo',
      targetDate: '2026-11-26',
      filename: 'reopen.png',
      mimeType: 'image/png',
      dataUrl,
      fileSize: dataUrl.length,
      status: 'pending',
      attempts: 0,
      createdAt: 4000,
      updatedAt: 4000,
    });
    await fakeDb.days.put({
      id: '2026-11-26',
      date: '2026-11-26',
      freeHours: 8,
      review: { worked: '', blocked: '', change: '' },
      sheetData: {
        diary: {
          date: '2026-11-26',
          text: 'Persisted before browser closed',
          photos: [
            { id: 'media-restart', operationId: 'op-photo-restart', url: 'offline-media://media-restart', filename: 'reopen.png', uploadedAt: 4000, pending: true },
          ],
          createdAt: 4000,
          updatedAt: 4000,
        },
      },
      updatedAt: 4000,
      deleted: false,
      isSample: false,
      synced: 0,
    });

    // Serialize entire IndexedDB state to simulate browser closing & disk persistence
    const savedBrowserStorage = serializeBackingState(activeState);

    // Wipe runtime memory & rehydrate on reopened session
    activeState = createEmptyBackingState();
    activeState = hydrateBackingState(savedBrowserStorage);

    expect((await fakeDb.offlineMedia.toArray()).length).toBe(1);
    expect((await fakeDb.days.get('2026-11-26'))?.synced).toBe(0);

    // Come online and trigger reopen sync
    onlineFlag = true;
    await syncEngineModule.syncEngine.triggerSync();

    expect(cloudinaryUploadCount).toBe(1);
    expect((await fakeDb.offlineMedia.toArray()).length).toBe(0);
    const syncedDay = await fakeDb.days.get('2026-11-26');
    expect(syncedDay?.synced).toBe(1);
    expect(syncedDay?.sheetData?.diary?.photos[0].url).toMatch(/^https:\/\/res\.cloudinary\.com\//);
  });

  it('Scenario 6: Interrupted upload idempotency prevents duplicate uploads and preserves in-flight post-sync edits', async () => {
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const dataUrl = `data:image/png;base64,${tinyPngB64}`;

    await fakeDb.offlineMedia.put({
      id: 'media-idemp',
      operationId: 'op-photo-idempotent-1',
      targetType: 'diary_photo',
      targetDate: '2026-11-27',
      filename: 'idempotent.png',
      mimeType: 'image/png',
      dataUrl,
      fileSize: dataUrl.length,
      status: 'pending',
      attempts: 0,
      createdAt: 5000,
      updatedAt: 5000,
    });
    await fakeDb.days.put({
      id: '2026-11-27',
      date: '2026-11-27',
      freeHours: 8,
      review: { worked: '', blocked: '', change: '' },
      sheetData: {
        diary: {
          date: '2026-11-27',
          text: 'Initial text before interruption',
          photos: [
            { id: 'media-idemp', operationId: 'op-photo-idempotent-1', url: 'offline-media://media-idemp', filename: 'idempotent.png', uploadedAt: 5000, pending: true },
          ],
          createdAt: 5000,
          updatedAt: 5000,
        },
      },
      updatedAt: 5000,
      deleted: false,
      isSample: false,
      synced: 0,
    });

    // Simulate network drop AFTER server completed upload on attempt 1 (response lost before client saves it!)
    let dropUploadResponseOnce = true;
    let editDuringSyncOnce = true;
    customFetchHook = async (url, init) => {
      if (url === '/api/files' && init?.method === 'POST' && dropUploadResponseOnce) {
        dropUploadResponseOnce = false;
        const req = {
          headers: new Headers(init.headers),
          formData: async () => init.body as FormData,
        } as any;
        await filesRoute.POST(req); // Upload actually succeeded on server!
        throw new TypeError('Connection reset before client read response');
      }
      if (url === '/api/sync' && init?.method === 'POST' && editDuringSyncOnce) {
        editDuringSyncOnce = false;
        const req = new Request('http://localhost/api/sync', {
          method: 'POST',
          headers: init.headers,
          body: init.body,
        }) as any;
        const res = await syncRoute.POST(req);
        // Simulate user editing the Day while /api/sync was in flight!
        const current = await fakeDb.days.get('2026-11-27');
        if (current) {
          await fakeDb.days.put({
            ...current,
            sheetData: {
              ...current.sheetData,
              notes: 'Typed while sync was in-flight',
              notesUpdatedAt: Date.now() + 5000,
            },
            updatedAt: Date.now() + 5000,
            synced: 0,
          });
        }
        return res;
      }
      return null;
    };

    // Attempt 1: upload response dropped, while a concurrent text edit arrives during /api/sync
    await syncEngineModule.syncEngine.triggerSync();
    expect(cloudinaryUploadCount).toBe(1);
    expect((await fakeDb.offlineMedia.get('media-idemp'))?.status).toBe('failed');
    expect((await fakeDb.days.get('2026-11-27'))?.synced).toBe(0);
    const serverDayAttempt1 = localDbModule.getLocalDay('2026-11-27');
    expect(serverDayAttempt1?.sheetData?.diary?.photos).toEqual([]); // placeholder stripped cleanly
    expect(serverDayAttempt1?.sheetData?.notes).toBeUndefined(); // post-request edit was not yet pushed

    // Attempt 2 (retry): same operationId deduplicates WITHOUT second Cloudinary upload, AND pushes in-flight edit!
    await syncEngineModule.syncEngine.triggerSync();
    expect(cloudinaryUploadCount).toBe(1); // STILL 1 — zero duplicate Cloudinary upload!
    expect((await fakeDb.offlineMedia.toArray()).length).toBe(0);

    const syncedDay = await fakeDb.days.get('2026-11-27');
    expect(syncedDay?.synced).toBe(1);
    expect(syncedDay?.sheetData?.notes).toBe('Typed while sync was in-flight');
    const finalServerDay = localDbModule.getLocalDay('2026-11-27');
    expect(finalServerDay?.sheetData?.notes).toBe('Typed while sync was in-flight');
    expect(finalServerDay?.sheetData?.diary?.photos).toHaveLength(1);
    expect(finalServerDay?.sheetData?.diary?.photos[0].url).toMatch(/^https:\/\/res\.cloudinary\.com\//);

    // Direct clean-sync race check (no media error): editing a record while /api/sync is in flight keeps synced === 0
    await fakeDb.days.put({
      id: '2026-11-29',
      date: '2026-11-29',
      freeHours: 8,
      review: { worked: '', blocked: '', change: '' },
      sheetData: { notes: 'v1', notesUpdatedAt: 7000 },
      updatedAt: 7000,
      deleted: false,
      isSample: false,
      synced: 0,
    });
    let raceOnce = true;
    customFetchHook = async (url, init) => {
      if (url === '/api/sync' && init?.method === 'POST' && raceOnce) {
        raceOnce = false;
        const req = new Request('http://localhost/api/sync', {
          method: 'POST',
          headers: init.headers,
          body: init.body,
        }) as any;
        const res = await syncRoute.POST(req);
        const cur = await fakeDb.days.get('2026-11-29');
        if (cur) {
          await fakeDb.days.put({
            ...cur,
            sheetData: {
              ...cur.sheetData,
              notes: 'v2-during-inflight',
              notesUpdatedAt: 9000,
              notesBaseUpdatedAt: 7000,
            },
            updatedAt: 9000,
            synced: 0,
          });
        }
        return res;
      }
      return null;
    };
    await syncEngineModule.syncEngine.triggerSync();
    expect((await fakeDb.days.get('2026-11-29'))?.synced).toBe(0);
    expect((await fakeDb.days.get('2026-11-29'))?.sheetData?.notes).toBe('v2-during-inflight');

    // Verify automatic follow-up sync flushes the in-flight edit to server cleanly
    await new Promise(resolve => setTimeout(resolve, 650));
    expect((await fakeDb.days.get('2026-11-29'))?.synced).toBe(1);
    expect(localDbModule.getLocalDay('2026-11-29')?.sheetData?.notes).toBe('v2-during-inflight');
  });

  it('Scenario 7 & 8: Conflict resolution preserves concurrent multi-device Day edits cleanly and keeps legacy data intact', async () => {
    // Disjoint conflict: Mobile updated diary offline at t=100, Server has PC notes from t=200 + legacy photo
    const localMobile: Day = {
      id: '2026-11-28',
      date: '2026-11-28',
      freeHours: 9,
      review: { worked: 'Mobile focus', blocked: '', change: '' },
      sheetData: {
        diary: {
          date: '2026-11-28',
          text: 'Mobile offline entry',
          textUpdatedAt: 100,
          photos: [
            { id: 'mob-p1', url: 'https://res.cloudinary.com/demo/mob.jpg', filename: 'mob.jpg', uploadedAt: 100 },
          ],
          createdAt: 100,
          updatedAt: 100,
        },
      },
      updatedAt: 100,
      deleted: false,
      isSample: false,
      synced: 0,
    };
    const remotePc: Day = {
      id: '2026-11-28',
      date: '2026-11-28',
      freeHours: 8,
      review: { worked: '', blocked: 'Meetings', change: '' },
      sheetData: {
        notes: 'PC Important Notes',
        notesUpdatedAt: 200,
        diary: {
          date: '2026-11-28',
          text: 'PC concurrent edit',
          textUpdatedAt: 200,
          photos: [
            { id: 'legacy-p1', url: 'https://res.cloudinary.com/demo/legacy.jpg', filename: 'legacy.jpg', uploadedAt: 50 },
          ],
          createdAt: 50,
          updatedAt: 200,
        },
      },
      updatedAt: 200,
      deleted: false,
      isSample: false,
    };

    const resolved = resolveRecordConflict(localMobile, remotePc);
    expect(resolved.recordToSave.sheetData?.notes).toBe('PC Important Notes');
    expect(resolved.recordToSave.sheetData?.diary?.photos.map(p => p.id)).toEqual(['legacy-p1', 'mob-p1']);
    expect(resolved.recordToSave.sheetData?.diary?.text).toContain('PC concurrent edit');
    expect(resolved.recordToSave.sheetData?.diary?.text).toContain('Mobile offline entry');

    // Repeating merge with already merged record does NOT duplicate conflict divider
    const serverMerged = mergeServerDayRecord(remotePc, localMobile);
    const secondMerge = mergeServerDayRecord(serverMerged, serverMerged);
    expect(secondMerge.sheetData?.diary?.text).toBe(serverMerged.sheetData?.diary?.text);

    // Atomic Task conflict: newer updatedAt wins deterministically
    const taskRes = mergeServerChanges(
      [
        {
          id: 'task-1',
          date: '2026-11-28',
          sectionId: 'sec-1',
          title: 'Local Newer Title',
          description: '',
          strategy: '',
          doneMeans: '',
          estimatedMinutes: 30,
          priority: 'High',
          mustDo: false,
          tags: [],
          icon: '',
          textColor: '',
          image: null,
          isCompleted: true,
          completedAt: 500,
          order: 0,
          createdAt: 100,
          updatedAt: 500,
          deleted: false,
          isSample: false,
          synced: 0,
        },
      ],
      [
        {
          id: 'task-1',
          date: '2026-11-28',
          sectionId: 'sec-1',
          title: 'Older Remote Title',
          description: '',
          strategy: '',
          doneMeans: '',
          estimatedMinutes: 30,
          priority: 'High',
          mustDo: false,
          tags: [],
          icon: '',
          textColor: '',
          image: null,
          isCompleted: false,
          completedAt: null,
          order: 0,
          createdAt: 100,
          updatedAt: 300,
          deleted: false,
          isSample: false,
        },
      ]
    );
    expect(taskRes.merged[0].title).toBe('Local Newer Title');
    expect(taskRes.merged[0].synced).toBe(0);
  });
});
