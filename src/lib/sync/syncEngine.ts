import {
  db,
  getUnsyncedChanges,
  getUnsyncedCount,
  getLastServerSeq,
  setLastServerSeq,
  getLastSyncedTime,
  setLastSyncedTime,
} from '@/lib/db';
import { resolveRecordConflict, calculateBackoffDelay } from './syncLogic';
import type { Day, SyncStatus, SyncPayload, SyncResponse } from '@/types';
import type { BookRecord } from '@/lib/books/types';
import { apiFetch } from '@/lib/api/apiClient';
import { getSocket, notifySyncUpdate, refreshSocketAuthorization } from './socketClient';

type SyncListener = (state: SyncEngineState) => void;
type RemoteChangeListener = () => void;

export interface SyncEngineState {
  status: SyncStatus;
  unsyncedCount: number;
  lastSyncedAt: number | null;
  errorMessage: string | null;
  warningIfStale: boolean;
  secondsUntilSync?: number;
}

function dataUrlToBlob(dataUrl: string, fallbackMime = 'image/jpeg'): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    return new Blob([dataUrl], { type: fallbackMime });
  }
  const header = dataUrl.slice(0, commaIdx);
  const b64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /data:([^;]+);base64/i.exec(header);
  const mimeType = mimeMatch?.[1] || fallbackMime;
  const binaryString = atob(b64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function sanitizeDayForCloudPush(day: Day): Day {
  const photos = day.sheetData?.diary?.photos;
  if (!photos || photos.length === 0) return day;

  // Never push device-local `offline-media://` URLs to shared DB; those upload first and update `day` cleanly once confirmed.
  const cloudPhotos = photos.filter(p => !p.url.startsWith('offline-media://') && !p.pending);
  if (cloudPhotos.length === photos.length) return day;

  return {
    ...day,
    sheetData: {
      ...day.sheetData,
      diary: {
        ...day.sheetData!.diary!,
        photos: cloudPhotos,
      },
    },
  };
}

class SyncEngine {
  private state: SyncEngineState = {
    status: 'idle',
    unsyncedCount: 0,
    lastSyncedAt: null,
    errorMessage: null,
    warningIfStale: false,
  };

  private listeners = new Set<SyncListener>();
  private remoteListeners = new Set<RemoteChangeListener>();
  private isSyncing = false;
  private syncRequestedWhileBusy = false;
  private retryCount = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private countdownInterval: NodeJS.Timeout | null = null;
  private syncCountdown = 0;
  private firstUnsyncedTimestamp: number | null = null;
  private initialized = false;

  public init() {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    // Load last sync time
    getLastSyncedTime().then(time => {
      this.state.lastSyncedAt = time;
      this.notifyListeners();
    });

    // Check unsynced records initially (including pending offline media & queued operations after browser restart)
    this.refreshUnsyncedCount();

    // Listen to network changes
    window.addEventListener('online', () => {
      this.retryCount = 0;
      refreshSocketAuthorization();
      this.triggerSync();
    });

    window.addEventListener('offline', () => {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.countdownInterval) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
      }
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      this.syncCountdown = 0;
      this.updateState({
        status: 'offline',
        secondsUntilSync: 0,
        errorMessage: null,
        warningIfStale: false,
      });
      void this.refreshUnsyncedCount();
    });

    // Real-time synchronization via Socket.IO across Phone and PC
    const socket = getSocket();
    if (socket) {
      socket.on('sync:remote_update', () => {
        if (navigator.onLine) {
          this.triggerSync();
        }
      });
    }

    // Flush pending edits when user backgrounds or closes tab if online
    window.addEventListener('pagehide', () => {
      if (navigator.onLine && !this.isSyncing && this.state.unsyncedCount > 0) {
        this.triggerSync();
      }
    });

    // Sync on focus/visibility
    window.addEventListener('focus', () => {
      if (navigator.onLine && !this.isSyncing && !this.debounceTimer) {
        this.triggerSync();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (navigator.onLine && !this.isSyncing && this.state.unsyncedCount > 0) {
          this.triggerSync();
        }
      } else if (navigator.onLine && !this.isSyncing && !this.debounceTimer) {
        this.triggerSync();
      }
    });

    // Periodic sync check every 30 seconds
    setInterval(() => {
      if (navigator.onLine && !this.isSyncing && !document.hidden && !this.debounceTimer) {
        this.triggerSync();
      }
    }, 30000);

    // Periodic background sync when hidden
    setInterval(() => {
      if (navigator.onLine && !this.isSyncing && document.hidden) {
        this.triggerSync();
      }
    }, 60000);

    // Stale changes check every 30 seconds
    setInterval(() => {
      this.checkStaleChanges();
    }, 30000);

    // Initial startup sync so reopened sessions push queued offline changes immediately
    setTimeout(() => {
      this.triggerSync();
    }, 300);
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  public subscribeRemoteChanges(listener: RemoteChangeListener): () => void {
    this.remoteListeners.add(listener);
    return () => this.remoteListeners.delete(listener);
  }

  private notifyRemoteListeners() {
    for (const listener of this.remoteListeners) {
      try {
        listener();
      } catch (err) {
        console.warn('[SyncEngine] Remote listener error:', err);
      }
    }
  }

  public getState(): SyncEngineState {
    return this.state;
  }

  private notifyListeners() {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private updateState(partial: Partial<SyncEngineState>) {
    this.state = { ...this.state, ...partial };
    this.notifyListeners();
  }

  public async refreshUnsyncedCount(): Promise<number> {
    try {
      const count = await getUnsyncedCount();

      if (count > 0 && !this.firstUnsyncedTimestamp) {
        this.firstUnsyncedTimestamp = Date.now();
      } else if (count === 0) {
        this.firstUnsyncedTimestamp = null;
      }

      this.checkStaleChanges();
      const online = typeof navigator === 'undefined' ? true : navigator.onLine;
      const nextStatus: SyncStatus = !online
        ? 'offline'
        : count > 0 && this.state.status !== 'syncing'
        ? 'changes_waiting'
        : count === 0 && (this.state.status === 'offline' || this.state.status === 'changes_waiting')
        ? 'all_saved'
        : this.state.status;

      this.updateState({
        unsyncedCount: count,
        status: nextStatus,
        ...(online ? {} : { errorMessage: null, warningIfStale: false }),
      });

      return count;
    } catch {
      return 0;
    }
  }

  private checkStaleChanges() {
    if (this.state.unsyncedCount > 0 && navigator.onLine && this.firstUnsyncedTimestamp) {
      const fiveMinutesMs = 5 * 60 * 1000;
      const isStale = Date.now() - this.firstUnsyncedTimestamp > fiveMinutesMs;
      if (this.state.warningIfStale !== isStale) {
        this.updateState({ warningIfStale: isStale });
      }
    } else {
      if (this.state.warningIfStale) {
        this.updateState({ warningIfStale: false });
      }
    }
  }

  public notifyLocalMutation() {
    void this.refreshUnsyncedCount();

    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.countdownInterval) clearInterval(this.countdownInterval);
    this.debounceTimer = null;
    this.countdownInterval = null;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.syncCountdown = 0;
      this.updateState({
        status: 'offline',
        secondsUntilSync: 0,
        errorMessage: null,
        warningIfStale: false,
      });
      return;
    }

    this.syncCountdown = 120;
    this.updateState({
      status: 'changes_waiting',
      secondsUntilSync: 120,
    });

    this.countdownInterval = setInterval(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (this.countdownInterval) clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        this.syncCountdown = 0;
        this.updateState({
          status: 'offline',
          secondsUntilSync: 0,
          errorMessage: null,
          warningIfStale: false,
        });
        return;
      }
      this.syncCountdown -= 1;
      if (this.syncCountdown > 0) {
        this.updateState({
          status: 'changes_waiting',
          secondsUntilSync: this.syncCountdown,
        });
      } else {
        if (this.countdownInterval) clearInterval(this.countdownInterval);
        this.countdownInterval = null;
      }
    }, 1000);

    this.debounceTimer = setTimeout(() => {
      if (this.countdownInterval) clearInterval(this.countdownInterval);
      this.countdownInterval = null;
      this.debounceTimer = null;
      this.updateState({ secondsUntilSync: 0 });
      this.triggerSync();
    }, 120000);
  }

  /**
   * Phase 1 (Ordered dependency): Upload any offline staged photos with idempotent operationIds,
   * then rewrite local `offline-media://<id>` placeholders inside Day diary entries to Cloudinary URLs.
   */
  public async processOfflineMediaQueue(): Promise<{
    abortAuth: boolean;
    pendingDates: Set<string>;
    hadError: boolean;
    uploadedCount: number;
  }> {
    const pendingDates = new Set<string>();
    let hadError = false;
    let uploadedCount = 0;

    const queued = await db.offlineMedia
      .where('status')
      .anyOf(['pending', 'uploading', 'failed'])
      .sortBy('createdAt');

    for (const item of queued) {
      const now = Date.now();
      await db.offlineMedia.update(item.id, {
        status: 'uploading',
        attempts: (item.attempts || 0) + 1,
        updatedAt: now,
      });

      try {
        const blob = dataUrlToBlob(item.dataUrl, item.mimeType || 'image/jpeg');
        const file = new File([blob], item.filename, { type: item.mimeType || 'image/jpeg' });
        const formData = new FormData();
        formData.append('file', file);
        formData.append('folder', 'samsspace/diary');
        formData.append('operationId', item.operationId);

        const res = await apiFetch('/api/files', {
          method: 'POST',
          body: formData,
        });

        if (res.status === 401) {
          await db.offlineMedia.update(item.id, {
            status: 'failed',
            lastError: 'Authentication required',
            updatedAt: Date.now(),
          });
          pendingDates.add(item.targetDate);
          return { abortAuth: true, pendingDates, hadError: true, uploadedCount };
        }

        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.file?.secureUrl) {
          throw new Error(data?.error || `Upload failed (${res.status})`);
        }

        const cloudFile = data.file;
        await db.offlineMedia.update(item.id, {
          status: 'uploaded',
          uploadedUrl: cloudFile.secureUrl,
          uploadedFileId: cloudFile.id,
          lastError: undefined,
          updatedAt: Date.now(),
        });

        // Upgrade matching photo reference on the Day record inside a transaction so newer text is preserved
        await db.transaction('rw', db.days, async () => {
          const day = await db.days.get(item.targetDate);
          if (!day?.sheetData?.diary) return;
          const existingPhotos = day.sheetData.diary.photos || [];
          const nextPhotos = existingPhotos.map(p =>
            p.url === `offline-media://${item.id}` || p.operationId === item.operationId
              ? {
                  ...p,
                  url: cloudFile.secureUrl,
                  fileId: cloudFile.id,
                  pending: false,
                  operationId: item.operationId,
                  uploadedAt: cloudFile.createdAt || p.uploadedAt || Date.now(),
                }
              : p
          );
          await db.days.put({
            ...day,
            sheetData: {
              ...day.sheetData,
              diary: {
                ...day.sheetData.diary,
                photos: nextPhotos,
                updatedAt: Math.max(day.sheetData.diary.updatedAt || 0, Date.now()),
              },
            },
            updatedAt: Math.max(day.updatedAt || 0, Date.now()),
            synced: 0,
          });
        });

        uploadedCount += 1;
      } catch (err: any) {
        hadError = true;
        pendingDates.add(item.targetDate);
        await db.offlineMedia.update(item.id, {
          status: 'failed',
          lastError: err?.message || 'Photo upload failed',
          updatedAt: Date.now(),
        });
      }
    }

    return { abortAuth: false, pendingDates, hadError, uploadedCount };
  }

  /**
   * Phase 2 (FIFO operation queue): Execute queued book updates, book deletes, and file deletes.
   * Operations are only cleared once the server confirms completion (or returns 404 already-gone).
   */
  public async processPendingSyncOps(): Promise<{
    abortAuth: boolean;
    hadError: boolean;
    appliedBookChange: boolean;
  }> {
    let hadError = false;
    let appliedBookChange = false;

    const ops = await db.syncOps
      .where('status')
      .anyOf(['pending', 'processing', 'failed'])
      .sortBy('createdAt');

    for (const op of ops) {
      await db.syncOps.update(op.id, {
        status: 'processing',
        attempts: (op.attempts || 0) + 1,
        updatedAt: Date.now(),
      });

      try {
        if (op.kind === 'book_delete') {
          const res = await apiFetch(`/api/books/${encodeURIComponent(op.entityId)}`, {
            method: 'DELETE',
          });
          if (res.status === 401) {
            await db.syncOps.update(op.id, { status: 'failed', lastError: 'Authentication required' });
            return { abortAuth: true, hadError: true, appliedBookChange };
          }
          if (res.ok || res.status === 404) {
            await db.transaction('rw', [db.books, db.bookTombstones, db.syncOps], async () => {
              await db.books.delete(op.entityId);
              await db.bookTombstones.put({
                id: op.entityId,
                deletedAt: op.payload?.deletedAt || Date.now(),
              });
              await db.syncOps.delete(op.id);
            });
            appliedBookChange = true;
            continue;
          }
          throw new Error(`Book delete failed (${res.status})`);
        }

        if (op.kind === 'book_update') {
          const tomb = await db.bookTombstones.get(op.entityId);
          if (tomb) {
            await db.syncOps.delete(op.id);
            continue;
          }
          const res = await apiFetch(`/api/books/${encodeURIComponent(op.entityId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(op.payload || {}),
          });
          if (res.status === 401) {
            await db.syncOps.update(op.id, { status: 'failed', lastError: 'Authentication required' });
            return { abortAuth: true, hadError: true, appliedBookChange };
          }
          if (res.status === 404) {
            // Book was deleted remotely; record tombstone & clean local copy cleanly
            await db.transaction('rw', [db.books, db.bookTombstones, db.syncOps], async () => {
              await db.books.delete(op.entityId);
              await db.bookTombstones.put({ id: op.entityId, deletedAt: Date.now() });
              await db.syncOps.delete(op.id);
            });
            appliedBookChange = true;
            continue;
          }
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            throw new Error(data?.error || `Book update failed (${res.status})`);
          }
          if (data?.book) {
            const stillDeleted = await db.bookTombstones.get(op.entityId);
            if (!stillDeleted) {
              await db.books.put(data.book as BookRecord);
            }
          }
          await db.syncOps.delete(op.id);
          appliedBookChange = true;
          continue;
        }

        if (op.kind === 'file_delete') {
          const res = await apiFetch(
            `/api/files/${encodeURIComponent(op.entityId)}?idempotent=1`,
            { method: 'DELETE' }
          );
          if (res.status === 401) {
            await db.syncOps.update(op.id, { status: 'failed', lastError: 'Authentication required' });
            return { abortAuth: true, hadError: true, appliedBookChange };
          }
          if (res.ok || res.status === 404) {
            await db.syncOps.delete(op.id);
            continue;
          }
          throw new Error(`File delete failed (${res.status})`);
        }
      } catch (err: any) {
        hadError = true;
        await db.syncOps.update(op.id, {
          status: 'failed',
          lastError: err?.message || 'Operation failed',
          updatedAt: Date.now(),
        });
      }
    }

    return { abortAuth: false, hadError, appliedBookChange };
  }

  /**
   * Synchronize books & deletion tombstones from the server into local Dexie,
   * never overwriting pending offline deletes or updates.
   */
  public async syncBooksSnapshot(): Promise<boolean> {
    try {
      const res = await apiFetch('/api/books');
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.books)) return false;

      const serverBooks: BookRecord[] = data.books;
      const serverDeletedIds: string[] = Array.isArray(data.deletedBookIds) ? data.deletedBookIds : [];
      const serverTombstones: Array<{ id: string; userId?: string; deletedAt: number }> = Array.isArray(data.tombstones)
        ? data.tombstones
        : serverDeletedIds.map(id => ({ id, deletedAt: Date.now() }));

      let changed = false;

      await db.transaction('rw', [db.books, db.bookTombstones, db.syncOps], async () => {
        const pendingDeletes = new Set(
          (await db.syncOps.where('kind').equals('book_delete').toArray()).map(op => op.entityId)
        );
        const pendingUpdates = await db.syncOps.where('kind').equals('book_update').toArray();
        const pendingUpdateById = new Map(pendingUpdates.map(op => [op.entityId, op]));

        for (const tomb of serverTombstones) {
          const existingTomb = await db.bookTombstones.get(tomb.id);
          if (!existingTomb) changed = true;
          await db.bookTombstones.put(tomb);
          const localBook = await db.books.get(tomb.id);
          if (localBook) {
            await db.books.delete(tomb.id);
            changed = true;
          }
        }

        const localTombstoneIds = new Set((await db.bookTombstones.toArray()).map(t => t.id));
        const serverBookIds = new Set(serverBooks.map(b => b.id));

        const existingLocalBooks = await db.books.toArray();
        for (const lb of existingLocalBooks) {
          if (localTombstoneIds.has(lb.id) || pendingDeletes.has(lb.id) || !serverBookIds.has(lb.id)) {
            await db.books.delete(lb.id);
            changed = true;
          }
        }

        for (const sb of serverBooks) {
          if (localTombstoneIds.has(sb.id) || pendingDeletes.has(sb.id)) continue;
          const pendingUpd = pendingUpdateById.get(sb.id);
          const mergedBook =
            pendingUpd && pendingUpd.updatedAt >= (sb.updatedAt || 0)
              ? { ...sb, ...pendingUpd.payload, updatedAt: pendingUpd.updatedAt }
              : sb;
          const prev = await db.books.get(sb.id);
          if (!prev || JSON.stringify(prev) !== JSON.stringify(mergedBook)) {
            await db.books.put(mergedBook);
            changed = true;
          }
        }
      });

      return changed;
    } catch {
      return false;
    }
  }

  public async triggerSync(): Promise<void> {
    if (this.isSyncing) {
      this.syncRequestedWhileBusy = true;
      return;
    }
    if (typeof window === 'undefined') return;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    this.syncCountdown = 0;
    this.updateState({ secondsUntilSync: 0 });

    if (!navigator.onLine) {
      await this.refreshUnsyncedCount();
      this.updateState({ status: 'offline', errorMessage: null, warningIfStale: false });
      return;
    }

    refreshSocketAuthorization();

    this.isSyncing = true;
    this.updateState({ status: 'syncing', errorMessage: null });

    try {
      // Phase 1: Upload queued photos first (ordered dependency before Day URL reference sync)
      const mediaResult = await this.processOfflineMediaQueue();
      if (mediaResult.abortAuth) {
        this.updateState({ status: 'auth_required', errorMessage: null });
        this.isSyncing = false;
        return;
      }

      // Phase 2: Flush queued book updates/deletions and file deletions FIFO
      const opsResult = await this.processPendingSyncOps();
      if (opsResult.abortAuth) {
        this.updateState({ status: 'auth_required', errorMessage: null });
        this.isSyncing = false;
        return;
      }

      // Phase 3: Gather unsynced Dexie entities & capture pushed updatedAt timestamps to prevent post-request lost edits
      const unsynced = await getUnsyncedChanges();
      const lastServerSeq = await getLastServerSeq();

      const pushedTimestamps = {
        sections: new Map(unsynced.sections.map(r => [r.id, r.updatedAt])),
        tasks: new Map(unsynced.tasks.map(r => [r.id, r.updatedAt])),
        timeLogs: new Map(unsynced.timeLogs.map(r => [r.id, r.updatedAt])),
        days: new Map(unsynced.days.map(r => [r.id, r.updatedAt])),
        weeklyPlans: new Map((unsynced.weeklyPlans || []).map(r => [r.id, r.updatedAt])),
        monthlyPlans: new Map((unsynced.monthlyPlans || []).map(r => [r.id, r.updatedAt])),
      };

      const sanitizedDays = unsynced.days.map(sanitizeDayForCloudPush);
      const pushedDayById = new Map(sanitizedDays.map(d => [d.id, d]));

      const payload: SyncPayload = {
        lastServerSeq,
        sections: unsynced.sections,
        tasks: unsynced.tasks,
        timeLogs: unsynced.timeLogs,
        days: sanitizedDays,
        weeklyPlans: unsynced.weeklyPlans,
        monthlyPlans: unsynced.monthlyPlans,
      };

      const response = await apiFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.status === 401) {
        this.updateState({
          status: 'auth_required',
          errorMessage: null,
        });
        this.isSyncing = false;
        return;
      }

      if (response.status === 503) {
        this.updateState({
          status: 'offline',
          errorMessage: 'Cloud database not configured',
        });
        this.isSyncing = false;
        return;
      }

      if (!response.ok) {
        throw new Error(`Sync error: ${response.statusText}`);
      }

      const result: SyncResponse = await response.json();

      // 1. Mark pushed records as synced ONLY if they were NOT mutated locally while in-flight
      // and do NOT have un-uploaded offline photos still pending.
      const confirmedDayDates: string[] = [];
      await db.transaction(
        'rw',
        [db.sections, db.tasks, db.timeLogs, db.days, db.weeklyPlans, db.monthlyPlans],
        async () => {
          const markIfUnchanged = async <T extends { id: string; updatedAt: number }>(
            table: { get: (id: string) => Promise<T | undefined>; update: (id: string, changes: any) => Promise<any> },
            ids: string[] | undefined,
            pushedMap: Map<string, number>,
            skipIds?: Set<string>,
            onConfirmed?: (id: string) => void
          ) => {
            if (!ids) return;
            for (const id of ids) {
              if (skipIds?.has(id)) continue;
              const pushedAt = pushedMap.get(id);
              if (pushedAt === undefined) continue;
              const latest = await table.get(id);
              if (latest && latest.updatedAt <= pushedAt) {
                await table.update(id, { synced: 1 });
                onConfirmed?.(id);
              }
            }
          };

          await markIfUnchanged(db.sections, result.acknowledgedIds.sections, pushedTimestamps.sections);
          await markIfUnchanged(db.tasks, result.acknowledgedIds.tasks, pushedTimestamps.tasks);
          await markIfUnchanged(db.timeLogs, result.acknowledgedIds.timeLogs, pushedTimestamps.timeLogs);
          await markIfUnchanged(
            db.days,
            result.acknowledgedIds.days,
            pushedTimestamps.days,
            mediaResult.pendingDates,
            id => confirmedDayDates.push(id)
          );
          await markIfUnchanged(db.weeklyPlans, result.acknowledgedIds.weeklyPlans, pushedTimestamps.weeklyPlans);
          await markIfUnchanged(db.monthlyPlans, result.acknowledgedIds.monthlyPlans, pushedTimestamps.monthlyPlans);
        }
      );

      // Prune uploaded offlineMedia payloads only AFTER the Day record referencing them is synced to server
      if (confirmedDayDates.length > 0) {
        const uploadedMedia = await db.offlineMedia.where('status').equals('uploaded').toArray();
        const confirmedSet = new Set(confirmedDayDates);
        for (const item of uploadedMedia) {
          if (confirmedSet.has(item.targetDate)) {
            await db.offlineMedia.delete(item.id);
          }
        }
      }

      // 2. Apply remote changes into local Dexie with conflict-safe resolution
      let appliedRemoteChanges = 0;
      if (result.serverChanges) {
        const { sections, tasks, timeLogs, days, weeklyPlans, monthlyPlans } = result.serverChanges;

        await db.transaction(
          'rw',
          [db.sections, db.tasks, db.timeLogs, db.days, db.weeklyPlans, db.monthlyPlans],
          async () => {
            for (const s of sections) {
              const local = await db.sections.get(s.id);
              const { recordToSave, source } = resolveRecordConflict(local, s);
              await db.sections.put(recordToSave);
              if (source === 'remote') appliedRemoteChanges += 1;
            }
            for (const t of tasks) {
              const local = await db.tasks.get(t.id);
              const { recordToSave, source } = resolveRecordConflict(local, t);
              await db.tasks.put(recordToSave);
              if (source === 'remote') appliedRemoteChanges += 1;
            }
            for (const tl of timeLogs) {
              const local = await db.timeLogs.get(tl.id);
              const { recordToSave, source } = resolveRecordConflict(local, tl);
              await db.timeLogs.put(recordToSave);
              if (source === 'remote') appliedRemoteChanges += 1;
            }
            for (const d of days) {
              const local = await db.days.get(d.id);
              const pushedDay = pushedDayById.get(d.id);
              const isSelfEcho =
                Boolean(pushedDay) &&
                Boolean(local) &&
                local!.updatedAt > pushedDay!.updatedAt &&
                d.updatedAt <= pushedDay!.updatedAt &&
                (d.sheetData?.notes || '') === (pushedDay!.sheetData?.notes || '') &&
                (d.sheetData?.diary?.text || '') === (pushedDay!.sheetData?.diary?.text || '') &&
                (d.sheetData?.diary?.photos?.length || 0) === (pushedDay!.sheetData?.diary?.photos?.length || 0);
              if (isSelfEcho) {
                continue;
              }
              const { recordToSave, source } = resolveRecordConflict(local, d);
              await db.days.put(recordToSave);
              if (source === 'remote') appliedRemoteChanges += 1;
            }
            if (weeklyPlans) {
              for (const w of weeklyPlans) {
                const local = await db.weeklyPlans.get(w.id);
                const { recordToSave, source } = resolveRecordConflict(local, w);
                await db.weeklyPlans.put(recordToSave);
                if (source === 'remote') appliedRemoteChanges += 1;
              }
            }
            if (monthlyPlans) {
              for (const m of monthlyPlans) {
                const local = await db.monthlyPlans.get(m.id);
                const { recordToSave, source } = resolveRecordConflict(local, m);
                await db.monthlyPlans.put(recordToSave);
                if (source === 'remote') appliedRemoteChanges += 1;
              }
            }
          }
        );
      }

      // Phase 4: Pull latest books & tombstones from server
      const booksChanged = await this.syncBooksSnapshot();

      await setLastServerSeq(result.currentServerSeq);
      const now = Date.now();
      await setLastSyncedTime(now);

      const pushedChanges =
        unsynced.sections.length > 0 ||
        unsynced.tasks.length > 0 ||
        unsynced.timeLogs.length > 0 ||
        unsynced.days.length > 0 ||
        (unsynced.weeklyPlans?.length || 0) > 0 ||
        (unsynced.monthlyPlans?.length || 0) > 0 ||
        opsResult.appliedBookChange ||
        mediaResult.uploadedCount > 0;
      if (pushedChanges) notifySyncUpdate();

      if (appliedRemoteChanges > 0 || booksChanged || opsResult.appliedBookChange || mediaResult.uploadedCount > 0) {
        this.notifyRemoteListeners();
      }

      if (mediaResult.hadError || opsResult.hadError) {
        throw new Error('Some queued uploads or offline operations failed and will retry automatically.');
      }

      this.retryCount = 0;
      this.firstUnsyncedTimestamp = null;

      const remainingUnsynced = await this.refreshUnsyncedCount();
      this.updateState({
        status: remainingUnsynced > 0 ? 'changes_waiting' : 'all_saved',
        lastSyncedAt: now,
        warningIfStale: false,
        errorMessage: null,
      });

      // If merging remote changes produced a new local merged Day or in-flight edit remained, schedule immediate follow-up sync
      if (remainingUnsynced > 0) {
        setTimeout(() => this.triggerSync(), 500);
      }
    } catch (err: any) {
      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      await this.refreshUnsyncedCount();
      if (isOfflineNow) {
        this.updateState({
          status: 'offline',
          errorMessage: null,
          warningIfStale: false,
        });
        return;
      }

      this.retryCount += 1;
      const retryDelay = calculateBackoffDelay(this.retryCount);
      console.warn(`Sync failed, retrying in ${retryDelay}ms`, err);

      this.updateState({
        status: 'error',
        errorMessage: err.message || 'Sync failed',
      });

      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.triggerSync();
      }, retryDelay);
    } finally {
      this.isSyncing = false;
      if (this.syncRequestedWhileBusy) {
        this.syncRequestedWhileBusy = false;
        setTimeout(() => this.triggerSync(), 0);
      }
    }
  }
}

export const syncEngine = new SyncEngine();
