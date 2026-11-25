import type { Day, DayDiaryEntry, DayDiaryPhoto, DaySheetData } from '@/types';

export interface SyncableRecord {
  id: string;
  updatedAt: number;
  deleted: boolean;
  synced?: number;
  [key: string]: any;
}

const CONFLICT_DIVIDER = '\n\n--- [Other device edit] ---\n';

function isDayRecord(record: any): record is Day {
  return Boolean(
    record &&
      typeof record.date === 'string' &&
      ('sheetData' in record || 'review' in record)
  );
}

function mergeDistinctText(
  primaryText: string | undefined,
  secondaryText: string | undefined,
  primaryNewer: boolean
): string | undefined {
  const a = (primaryText || '').trim();
  const b = (secondaryText || '').trim();
  if (!a && !b) return primaryText ?? secondaryText;
  if (!a) return secondaryText;
  if (!b) return primaryText;
  if (a === b) return primaryText;

  const first = primaryNewer ? primaryText! : secondaryText!;
  const second = primaryNewer ? secondaryText! : primaryText!;

  // If the newer text already subsumes or was built directly on top of the older edit (without divider loss), keep newer cleanly.
  const secondNormalized = second.split(CONFLICT_DIVIDER)[0].trim();
  if (!secondNormalized || first.includes(secondNormalized)) {
    return first;
  }

  const firstNormalized = first.split(CONFLICT_DIVIDER)[0].trim();
  if (second.includes(firstNormalized)) {
    return second;
  }

  return `${first}${CONFLICT_DIVIDER}${secondNormalized}`;
}

function dedupePhotos(photos: DayDiaryPhoto[], deletedIds: Set<string>): DayDiaryPhoto[] {
  const byKey = new Map<string, DayDiaryPhoto>();

  for (const photo of photos) {
    if (!photo) continue;
    if (deletedIds.has(photo.id) || (photo.fileId && deletedIds.has(photo.fileId))) {
      continue;
    }
    const key = photo.operationId || photo.fileId || photo.id || photo.url;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, photo);
      continue;
    }
    // Prefer cloud URL over offline-media placeholder URL when matching the same photo
    const existingIsLocal = existing.url.startsWith('offline-media://') || existing.pending;
    const currentIsCloud = !photo.url.startsWith('offline-media://') && !photo.pending;
    if (existingIsLocal && currentIsCloud) {
      byKey.set(key, photo);
    }
  }

  return Array.from(byKey.values()).sort((a, b) => (a.uploadedAt || 0) - (b.uploadedAt || 0));
}

function mergeDiaryEntries(
  localDiary: DayDiaryEntry | undefined,
  remoteDiary: DayDiaryEntry | undefined,
  localUpdatedAt: number,
  remoteUpdatedAt: number
): DayDiaryEntry | undefined {
  if (!localDiary) return remoteDiary;
  if (!remoteDiary) return localDiary;

  const localTextAt = localDiary.textUpdatedAt ?? localUpdatedAt;
  const remoteTextAt = remoteDiary.textUpdatedAt ?? remoteUpdatedAt;
  const localTextNewer = localTextAt >= remoteTextAt;

  // Sequential same-lineage update check: if incoming directly built upon remote's timestamp (or vice versa), replace cleanly without conflict divider
  const isSequentialLineage =
    (localTextNewer &&
      localDiary.textBaseUpdatedAt !== undefined &&
      localDiary.textBaseUpdatedAt === remoteTextAt) ||
    (!localTextNewer &&
      remoteDiary.textBaseUpdatedAt !== undefined &&
      remoteDiary.textBaseUpdatedAt === localTextAt);

  let mergedText: string;
  if (isSequentialLineage) {
    mergedText = localTextNewer ? localDiary.text : remoteDiary.text;
  } else if (localDiary.textUpdatedAt && remoteDiary.textUpdatedAt && localDiary.textUpdatedAt === remoteDiary.textUpdatedAt) {
    mergedText = localTextNewer ? localDiary.text : remoteDiary.text;
  } else {
    mergedText = mergeDistinctText(localDiary.text, remoteDiary.text, localTextNewer) || '';
  }

  const deletedPhotoIds = Array.from(
    new Set([...(localDiary.deletedPhotoIds || []), ...(remoteDiary.deletedPhotoIds || [])])
  );
  const deletedSet = new Set(deletedPhotoIds);

  const mergedPhotos = dedupePhotos(
    [...(remoteDiary.photos || []), ...(localDiary.photos || [])],
    deletedSet
  );

  return {
    date: localDiary.date || remoteDiary.date,
    text: mergedText,
    textUpdatedAt: Math.max(localTextAt, remoteTextAt),
    photos: mergedPhotos,
    ...(deletedPhotoIds.length > 0 ? { deletedPhotoIds } : {}),
    createdAt: Math.min(localDiary.createdAt || Date.now(), remoteDiary.createdAt || Date.now()),
    updatedAt: Math.max(localDiary.updatedAt || 0, remoteDiary.updatedAt || 0),
  };
}

/**
 * Merge Day sheetData safely across devices without allowing one device's edits
 * (e.g., budget or notes) to wipe another device's independent fields (e.g., diary or photos).
 */
export function mergeDaySheetData(
  localSheet: DaySheetData | undefined,
  remoteSheet: DaySheetData | undefined,
  localUpdatedAt: number,
  remoteUpdatedAt: number,
  localHasPendingEdits: boolean
): DaySheetData | undefined {
  if (!localSheet) return remoteSheet;
  if (!remoteSheet) return localSheet;

  const localNewer = localUpdatedAt > remoteUpdatedAt;

  // Notes field
  const localNotesAt = localSheet.notesUpdatedAt ?? localUpdatedAt;
  const remoteNotesAt = remoteSheet.notesUpdatedAt ?? remoteUpdatedAt;
  const localNotesNewer = localNotesAt >= remoteNotesAt;
  const notesSequentialLineage =
    (localNotesNewer &&
      localSheet.notesBaseUpdatedAt !== undefined &&
      localSheet.notesBaseUpdatedAt === remoteNotesAt) ||
    (!localNotesNewer &&
      remoteSheet.notesBaseUpdatedAt !== undefined &&
      remoteSheet.notesBaseUpdatedAt === localNotesAt);

  const mergedNotes = !localHasPendingEdits || notesSequentialLineage
    ? localNotesNewer
      ? (localSheet.notes ?? remoteSheet.notes)
      : (remoteSheet.notes ?? localSheet.notes)
    : mergeDistinctText(localSheet.notes, remoteSheet.notes, localNotesNewer);

  // Diary field
  const mergedDiary = localHasPendingEdits
    ? mergeDiaryEntries(localSheet.diary, remoteSheet.diary, localUpdatedAt, remoteUpdatedAt)
    : remoteSheet.diary && localSheet.diary
    ? {
        ...remoteSheet.diary,
        photos: dedupePhotos(
          [...(remoteSheet.diary.photos || [])],
          new Set(remoteSheet.diary.deletedPhotoIds || [])
        ),
      }
    : remoteSheet.diary ?? localSheet.diary;

  // Schedule slots: merge keys cleanly with newer overall timestamp winning colliding slots
  const mergedSchedule =
    localSheet.schedule || remoteSheet.schedule
      ? localNewer
        ? { ...(remoteSheet.schedule || {}), ...(localSheet.schedule || {}) }
        : { ...(localSheet.schedule || {}), ...(remoteSheet.schedule || {}) }
      : undefined;

  const primary = localNewer ? localSheet : remoteSheet;
  const secondary = localNewer ? remoteSheet : localSheet;

  return {
    ...secondary,
    ...primary,
    notes: mergedNotes,
    notesUpdatedAt: Math.max(localNotesAt, remoteNotesAt),
    ...(mergedDiary ? { diary: mergedDiary } : {}),
    ...(mergedSchedule ? { schedule: mergedSchedule } : {}),
  };
}

export function mergeDayRecordsConflictSafe(local: Day | undefined, remote: Day): {
  recordToSave: Day;
  source: 'local' | 'remote';
} {
  if (!local) {
    return {
      recordToSave: { ...remote, synced: 1 },
      source: 'remote',
    };
  }

  const localIsUnsynced = local.synced === 0;

  if (!localIsUnsynced) {
    if (remote.updatedAt >= local.updatedAt) {
      // Preserve sibling sheetData keys from local only if remote somehow missed the whole sheetData object during legacy budget writes
      const mergedSheet = mergeDaySheetData(
        local.sheetData,
        remote.sheetData,
        local.updatedAt,
        remote.updatedAt,
        false
      );
      return {
        recordToSave: {
          ...remote,
          ...(mergedSheet ? { sheetData: mergedSheet } : {}),
          synced: 1,
        },
        source: 'remote',
      };
    }
    return {
      recordToSave: local,
      source: 'local',
    };
  }

  // Both local (unsynced) and incoming remote exist: merge disjoint domains and preserve concurrent text edits!
  const localNewer = local.updatedAt > remote.updatedAt;
  const mergedSheet = mergeDaySheetData(
    local.sheetData,
    remote.sheetData,
    local.updatedAt,
    remote.updatedAt,
    true
  );

  const primaryReview = localNewer ? local.review : remote.review;
  const secondaryReview = localNewer ? remote.review : local.review;
  const mergedReview = {
    ...(secondaryReview || {}),
    ...(primaryReview || {}),
    worked: (primaryReview?.worked || secondaryReview?.worked || ''),
    blocked: (primaryReview?.blocked || secondaryReview?.blocked || ''),
    change: (primaryReview?.change || secondaryReview?.change || ''),
  };

  const mergedRecord: Day = {
    ...(localNewer ? remote : local),
    ...(localNewer ? local : remote),
    freeHours: localNewer ? (local.freeHours ?? remote.freeHours) : (remote.freeHours ?? local.freeHours),
    review: mergedReview,
    ...(mergedSheet ? { sheetData: mergedSheet } : {}),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    deleted: localNewer ? local.deleted : remote.deleted,
    synced: 0, // Keep synced: 0 when local contributed unsynced offline data so server converges to merged state
  };

  // Check if local was strictly newer OR if merged contains local contributions not yet on remote
  if (localNewer || JSON.stringify(mergedRecord.sheetData || {}) !== JSON.stringify(remote.sheetData || {})) {
    return {
      recordToSave: mergedRecord,
      source: 'local',
    };
  }

  return {
    recordToSave: { ...mergedRecord, synced: 1 },
    source: 'remote',
  };
}

/**
 * Server-side conflict-safe Day merge used by both Neon Postgres and localDb.
 * Preserves disjoint domains (`notes` vs `diary` vs `schedule` vs `review`) and
 * concurrent edits even if one device synced while another was temporarily offline.
 */
export function mergeServerDayRecord(existing: Day | undefined, incoming: Day): Day {
  if (!existing) {
    return incoming;
  }

  const mergedSheet = mergeDaySheetData(
    incoming.sheetData,
    existing.sheetData,
    incoming.updatedAt,
    existing.updatedAt,
    true
  );

  const incomingNewer = incoming.updatedAt >= existing.updatedAt;
  const primaryReview = incomingNewer ? incoming.review : existing.review;
  const secondaryReview = incomingNewer ? existing.review : incoming.review;

  return {
    ...(incomingNewer ? existing : incoming),
    ...(incomingNewer ? incoming : existing),
    freeHours: incomingNewer ? (incoming.freeHours ?? existing.freeHours) : (existing.freeHours ?? incoming.freeHours),
    review: {
      ...(secondaryReview || {}),
      ...(primaryReview || {}),
      worked: primaryReview?.worked || secondaryReview?.worked || '',
      blocked: primaryReview?.blocked || secondaryReview?.blocked || '',
      change: primaryReview?.change || secondaryReview?.change || '',
    },
    ...(mergedSheet ? { sheetData: mergedSheet } : {}),
    updatedAt: Math.max(existing.updatedAt || 0, incoming.updatedAt || 0),
    deleted: incomingNewer ? incoming.deleted : existing.deleted,
  };
}

/**
 * Deterministic Conflict Resolution Rule:
 * - For Day records, merges independent domains (`notes`, `diary`, `photos`, `schedule`, `review`) cleanly without silent overwrites.
 * - For atomic records (tasks, sections, etc.), newest `updatedAt` wins while unsynced newer local edits stay local to push.
 */
export function resolveRecordConflict<T extends SyncableRecord>(
  local: T | undefined,
  remote: T
): { recordToSave: T; source: 'local' | 'remote' } {
  if (!local) {
    return {
      recordToSave: { ...remote, synced: 1 },
      source: 'remote',
    };
  }

  if (isDayRecord(remote) && isDayRecord(local)) {
    return mergeDayRecordsConflictSafe(local as unknown as Day, remote as unknown as Day) as unknown as {
      recordToSave: T;
      source: 'local' | 'remote';
    };
  }

  // If local has unsynced changes and local is strictly newer than remote:
  if (local.synced === 0 && local.updatedAt > remote.updatedAt) {
    return {
      recordToSave: local,
      source: 'local',
    };
  }

  // Otherwise, remote record is equal or newer, so remote wins:
  return {
    recordToSave: { ...remote, synced: 1 },
    source: 'remote',
  };
}

/**
 * Merge an array of incoming server changes into a local collection of records.
 */
export function mergeServerChanges<T extends SyncableRecord>(
  localRecords: T[],
  remoteChanges: T[]
): {
  merged: T[];
  appliedCount: number;
} {
  const localMap = new Map<string, T>(localRecords.map(r => [r.id, r]));
  let appliedCount = 0;

  for (const remote of remoteChanges) {
    const local = localMap.get(remote.id);
    const { recordToSave, source } = resolveRecordConflict(local, remote);
    localMap.set(remote.id, recordToSave);
    if (source === 'remote') {
      appliedCount += 1;
    }
  }

  return {
    merged: Array.from(localMap.values()),
    appliedCount,
  };
}

/**
 * Exponential backoff calculation for sync retries
 */
export function calculateBackoffDelay(attempt: number, baseMs = 3000, maxMs = 60000): number {
  const exp = Math.min(attempt, 6);
  const delay = Math.min(baseMs * Math.pow(2, exp), maxMs);
  // Add a small deterministic pseudo-jitter
  return Math.round(delay);
}
