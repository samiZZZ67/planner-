import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const metaStore = new Map<string, { key: string; value: unknown }>();
const syncOpsStore = new Map<string, unknown>();

interface KeyedRecord {
  key?: string;
  id?: string;
}

const makeSimpleTable = <T extends KeyedRecord>(store: Map<string, T>) => ({
  get: async (id: string) => store.get(id),
  put: async (val: T) => {
    const key = String(val.key ?? val.id);
    store.set(key, structuredClone(val));
    return key;
  },
  filter: () => ({
    count: async () => 0,
    toArray: async () => [],
  }),
  where: () => ({
    anyOf: () => ({
      count: async () => 0,
      sortBy: async () => [],
    }),
    equals: () => ({
      count: async () => 0,
      toArray: async () => [],
    }),
  }),
});

vi.mock('@/lib/db', () => ({
  db: {
    meta: makeSimpleTable(metaStore as unknown as Map<string, KeyedRecord>),
    sections: makeSimpleTable(new Map()),
    tasks: makeSimpleTable(new Map()),
    timeLogs: makeSimpleTable(new Map()),
    days: makeSimpleTable(new Map()),
    weeklyPlans: makeSimpleTable(new Map()),
    monthlyPlans: makeSimpleTable(new Map()),
    books: makeSimpleTable(new Map()),
    bookTombstones: makeSimpleTable(new Map()),
    offlineMedia: makeSimpleTable(new Map()),
    syncOps: makeSimpleTable(syncOpsStore as unknown as Map<string, KeyedRecord>),
    transaction: async (_m: string, _t: unknown, fn: () => Promise<unknown>) => await fn(),
  },
  getUnsyncedChanges: async () => ({
    sections: [],
    tasks: [],
    timeLogs: [],
    days: [],
    weeklyPlans: [],
    monthlyPlans: [],
  }),
  getUnsyncedCount: async () => 0,
  getLastServerSeq: async () => 0,
  setLastServerSeq: async () => undefined,
  getLastSyncedTime: async () => null,
  setLastSyncedTime: async () => undefined,
}));

function createStorageMock(map: Map<string, string>): Storage {
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('Offline Auth, 5-Hour Session Lock & Sync Persistence', () => {
  let localMap: Map<string, string>;
  let sessionMap: Map<string, string>;
  let onlineFlag: boolean;

  beforeEach(() => {
    vi.resetModules();
    metaStore.clear();
    syncOpsStore.clear();
    localMap = new Map();
    sessionMap = new Map();
    onlineFlag = true;

    const localMock = createStorageMock(localMap);
    const sessionMock = createStorageMock(sessionMap);

    vi.stubGlobal('localStorage', localMock);
    vi.stubGlobal('sessionStorage', sessionMock);
    vi.stubGlobal('window', {
      location: { origin: 'https://planner.example', href: 'https://planner.example/' },
      localStorage: localMock,
      sessionStorage: sessionMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      get onLine() {
        return onlineFlag;
      },
    });
    vi.stubGlobal('crypto', webcrypto);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('enforces a 5-hour idle limit and keeps saved session tokens across tabs, reloads, and after 5h lock', async () => {
    const auth = await import('./offlineAuth');

    expect(auth.SESSION_IDLE_LIMIT_MS).toBe(5 * 60 * 60 * 1000);

    auth.storeSessionToken('persistent-token-abc');
    const t0 = 1_700_000_000_000;
    auth.markSessionUnlocked({ offline: false, now: t0 });

    // Token persists in both localStorage and sessionStorage, and reading never deletes localStorage
    expect(localMap.get(auth.SESSION_TOKEN_KEY)).toBe('persistent-token-abc');
    expect(sessionMap.get(auth.SESSION_TOKEN_KEY)).toBe('persistent-token-abc');

    // Simulate opening a brand-new tab / PWA launch where sessionStorage starts empty
    sessionMap.clear();
    expect(auth.getStoredSessionToken()).toBe('persistent-token-abc');

    // 4h 59m 59s later: still authenticated (no immediate lock)
    const almost5h = t0 + 5 * 60 * 60 * 1000 - 1000;
    expect(auth.hasSessionIdleExpired(auth.getLastActivityTimestamp(), almost5h)).toBe(false);
    expect(
      auth.resolveStartupAuthState({
        hasToken: Boolean(auth.getStoredSessionToken()),
        locked: auth.isSessionLocked(),
        offlineSessionActive: auth.isOfflineSessionActive(),
        lastActivityMs: auth.getLastActivityTimestamp(),
        online: false,
        now: almost5h,
      })
    ).toEqual({
      authenticated: true,
      shouldVerifyOnline: false,
      reason: 'offline_active',
    });

    // At 5 hours exact: locks UI while preserving the saved session token even after 5h!
    const at5h = t0 + 5 * 60 * 60 * 1000;
    expect(
      auth.resolveStartupAuthState({
        hasToken: Boolean(auth.getStoredSessionToken()),
        locked: auth.isSessionLocked(),
        offlineSessionActive: auth.isOfflineSessionActive(),
        lastActivityMs: auth.getLastActivityTimestamp(),
        online: false,
        now: at5h,
      })
    ).toEqual({
      authenticated: false,
      shouldVerifyOnline: false,
      reason: 'idle_expired',
    });

    auth.markSessionLocked();
    expect(auth.isSessionLocked()).toBe(true);
    expect(auth.getStoredSessionToken()).toBe('persistent-token-abc');

    // Unlocking again restores access without needing to re-sign into cloud sync
    auth.markSessionUnlocked({ offline: true, now: at5h + 60_000 });
    expect(auth.isSessionLocked()).toBe(false);
    expect(auth.getStoredSessionToken()).toBe('persistent-token-abc');
  });

  it('synchronizes salted PBKDF2 offline password verifier without plaintext and unlocks offline after password changes or cache loss', async () => {
    const auth = await import('./offlineAuth');

    const verifier = await auth.syncOfflinePasswordVerifier('my-secret-passphrase');
    expect(verifier).not.toBeNull();
    expect(localMap.get(auth.OFFLINE_VERIFIER_KEY)).toBeTruthy();
    expect(localMap.get(auth.OFFLINE_VERIFIER_KEY)).not.toContain('my-secret-passphrase');
    expect(metaStore.get(auth.OFFLINE_VERIFIER_META_KEY)?.value).toBeTruthy();

    // Matches when offline and rejects wrong passwords
    onlineFlag = false;
    expect(await auth.verifyOfflinePassword('my-secret-passphrase')).toEqual({
      ok: true,
      reason: 'matched',
    });
    expect(await auth.verifyOfflinePassword('wrong-passphrase')).toEqual({
      ok: false,
      reason: 'mismatch',
    });

    // Fallback works even if crypto.subtle is unavailable (e.g., plain HTTP LAN access)
    vi.stubGlobal('crypto', undefined);
    expect(await auth.verifyOfflinePassword('my-secret-passphrase')).toEqual({
      ok: true,
      reason: 'matched',
    });
    vi.stubGlobal('crypto', webcrypto);

    // Recovers seamlessly from IndexedDB db.meta if localStorage verifier copy was cleared
    localMap.delete(auth.OFFLINE_VERIFIER_KEY);
    expect(await auth.verifyOfflinePassword('my-secret-passphrase')).toEqual({
      ok: true,
      reason: 'matched',
    });

    // Rotating the password on online login updates the offline verifier cleanly
    onlineFlag = true;
    await auth.syncOfflinePasswordVerifier('rotated-new-password');
    onlineFlag = false;
    expect(await auth.verifyOfflinePassword('my-secret-passphrase')).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(await auth.verifyOfflinePassword('rotated-new-password')).toEqual({
      ok: true,
      reason: 'matched',
    });
  });

  it('matches PBKDF2-SHA256 output identically between pure-JS fallback and WebCrypto SubtleCrypto', async () => {
    const auth = await import('./offlineAuth');
    const salt = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const jsDerived = auth.pbkdf2Sha256Js('test-password-123!', salt, 1000, 32);

    const key = await webcrypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('test-password-123!'),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const webDerived = new Uint8Array(
      await webcrypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations: 1000, hash: 'SHA-256' },
        key,
        256
      )
    );

    expect(Array.from(jsDerived)).toEqual(Array.from(webDerived));
  });

  it('keeps sync status offline without spurious error badges on offline mutations and syncs on reconnect', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url === '/api/sync') {
        return new Response(
          JSON.stringify({
            currentServerSeq: 1,
            acknowledgedIds: {
              sections: [],
              tasks: [],
              timeLogs: [],
              days: [],
              weeklyPlans: [],
              monthlyPlans: [],
            },
            serverChanges: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/books') {
        return new Response(JSON.stringify({ books: [], deletedBookIds: [], tombstones: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    onlineFlag = false;
    const { syncEngine } = await import('@/lib/sync/syncEngine');

    syncEngine.notifyLocalMutation();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(syncEngine.getState().status).toBe('offline');
    expect(syncEngine.getState().secondsUntilSync).toBe(0);
    expect(syncEngine.getState().errorMessage).toBeNull();

    // Come online after offline session -> triggerSync succeeds and clears offline state
    onlineFlag = true;
    await syncEngine.triggerSync();
    expect(syncEngine.getState().status).toBe('all_saved');
    expect(syncEngine.getState().errorMessage).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith('/api/sync', expect.objectContaining({ method: 'POST' }));
  });
});
