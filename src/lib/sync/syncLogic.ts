import type { Day, DayDiaryEntry, DayDiaryPhoto, DaySheetData } from '@/types';

export interface SyncableRecord {
  id: string;
  updatedAt: number;
  deleted: boolean;
  synced?: number;
}

const CONFLICT_DIVIDER = '\n\n--- [Other device edit] ---\n';
const CONFLICT_DIVIDER_PATTERN =
  '(?:<(?:div|p|span|b|strong)[^>]*>|<br\\s*\\/?>|\\s)*---\\s*\\[Other device edit\\]\\s*---(?:<\\/(?:div|p|span|b|strong)>|<br\\s*\\/?>|\\s)*';

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function normalizeForConflictCompare(raw: string): string {
  const withoutDividers = raw.replace(new RegExp(CONFLICT_DIVIDER_PATTERN, 'gi'), ' ');
  const plain = decodeBasicEntities(
    withoutDividers
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(?:div|p|li)>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );
  return plain.replace(/\s+/g, ' ').trim().toLowerCase();
}

function stripOuterEmptyMarkup(segment: string): string {
  return segment
    .replace(/^(?:\s|<br\s*\/?>|<div>(?:<br\s*\/?>|\s)*<\/div>|<p>(?:<br\s*\/?>|\s)*<\/p>)+/gi, '')
    .replace(/(?:\s|<br\s*\/?>|<div>(?:<br\s*\/?>|\s)*<\/div>|<p>(?:<br\s*\/?>|\s)*<\/p>)+$/gi, '')
    .trim();
}

function splitConflictSegments(raw: string): string[] {
  if (!raw) return [];
  const hasMarker = /\[Other device edit\]/i.test(raw);
  const regex = new RegExp(CONFLICT_DIVIDER_PATTERN, 'gi');
  return raw
    .split(regex)
    .map(seg => {
      let cleaned = stripOuterEmptyMarkup(seg);
      if (hasMarker) {
        cleaned = stripOuterEmptyMarkup(
          cleaned.replace(/(?:<(?:div|p)[^>]*>|<br\s*\/?>|\s)*---+\s*\[?(?:<\/(?:div|p)>|<br\s*\/?>|\s)*$/i, '')
        );
      }
      return cleaned;
    })
    .filter(seg => normalizeForConflictCompare(seg).length > 0);
}

function isTrivialDividerRemnant(seg: string, mainPlain: string): boolean {
  const plain = normalizeForConflictCompare(seg);
  const alnum = plain.replace(/[^a-z0-9]/gi, '');
  if (!alnum) return true;
  // Fragmented leftover when user manually tried to delete divider markers (e.g., "--- [", "-- 19")
  if (/^[-–—[\]\s0-9]{1,12}$/.test(plain)) {
    const digitsOrWords = plain.match(/[a-z0-9]+/g) || [];
    if (digitsOrWords.length === 0 || digitsOrWords.every(w => mainPlain.includes(w))) {
      return true;
    }
  }
  return false;
}

function areSegmentsRelatedDuplicate(segA: string, segB: string): boolean {
  const plainA = normalizeForConflictCompare(segA);
  const plainB = normalizeForConflictCompare(segB);
  if (!plainA || !plainB) return true;
  if (plainA === plainB) return true;
  if (plainA.includes(plainB) || plainB.includes(plainA)) return true;

  const wordsA = plainA.split(' ').filter(Boolean);
  const wordsB = plainB.split(' ').filter(Boolean);
  const minLen = Math.min(wordsA.length, wordsB.length);
  const maxLen = Math.max(wordsA.length, wordsB.length);
  if (minLen < 2) return false;

  const setB = new Set(wordsB);
  let shared = 0;
  for (const w of wordsA) {
    if (setB.has(w)) shared += 1;
  }

  if (minLen < 4) {
    return shared >= minLen - 1 && shared / maxLen >= 0.5;
  }

  return shared / minLen >= 0.72 && shared / maxLen >= 0.55;
}

/**
 * Removes repeated or near-identical `[Other device edit]` blocks caused by
 * historical sync loops while preserving genuinely distinct offline device edits.
 */
export function deduplicateConflictMarkers(raw: string | undefined): string {
  if (!raw) return raw ?? '';
  if (!/\[Other device edit\]/i.test(raw)) {
    return raw;
  }

  const segments = splitConflictSegments(raw);
  if (segments.length <= 1) {
    return segments[0] ?? '';
  }

  const kept: string[] = [];
  for (const seg of segments) {
    const primaryPlain = normalizeForConflictCompare(kept[0] || '');
    if (kept.length > 0 && isTrivialDividerRemnant(seg, primaryPlain)) {
      continue;
    }

    const dupIdx = kept.findIndex(existing => areSegmentsRelatedDuplicate(existing, seg));
    if (dupIdx >= 0) {
      const existingPlain = normalizeForConflictCompare(kept[dupIdx]);
      const segPlain = normalizeForConflictCompare(seg);
      // If both refer to the same entry, keep whichever copy isn't missing trailing words (unless kept already contains seg)
      if (segPlain.includes(existingPlain) && segPlain.length > existingPlain.length) {
        kept[dupIdx] = seg;
      }
      continue;
    }

    kept.push(seg);
  }

  return kept.join(CONFLICT_DIVIDER);
}

function isDayRecord(record: unknown): record is Day {
  if (!record || typeof record !== 'object') return false;
  const obj = record as Record<string, unknown>;
  return typeof obj.date === 'string' && ('sheetData' in obj || 'review' in obj);
}

function cleanDaySheetConflictMarkers(day: Day): Day {
  if (!day.sheetData) return day;
  const origNotes = day.sheetData.notes;
  const cleanedNotes = origNotes !== undefined ? deduplicateConflictMarkers(origNotes) : undefined;
  const origDiary = day.sheetData.diary;
  const cleanedDiary = origDiary
    ? { ...origDiary, text: deduplicateConflictMarkers(origDiary.text) }
    : undefined;

  if (cleanedNotes === origNotes && (!origDiary || cleanedDiary?.text === origDiary.text)) {
    return day;
  }

  return {
    ...day,
    sheetData: {
      ...day.sheetData,
      ...(cleanedNotes !== undefined ? { notes: cleanedNotes } : {}),
      ...(cleanedDiary ? { diary: cleanedDiary } : {}),
    },
  };
}

function mergeDistinctText(
  primaryText: string | undefined,
  secondaryText: string | undefined,
  primaryNewer: boolean
): string | undefined {
  const a = (primaryText || '').trim();
  const b = (secondaryText || '').trim();
  if (!a && !b) return primaryText ?? secondaryText;
  if (!a) return deduplicateConflictMarkers(secondaryText);
  if (!b) return deduplicateConflictMarkers(primaryText);
  if (a === b) return deduplicateConflictMarkers(primaryText);

  const first = deduplicateConflictMarkers(primaryNewer ? primaryText! : secondaryText!);
  const second = deduplicateConflictMarkers(primaryNewer ? secondaryText! : primaryText!);

  const firstSegs = splitConflictSegments(first);
  const secondSegs = splitConflictSegments(second);
  if (secondSegs.length === 0) return first;
  if (firstSegs.length === 0) return second;

  const extraDistinctSegments: string[] = [];
  for (const cand of secondSegs) {
    const alreadyRepresented =
      firstSegs.some(existing => areSegmentsRelatedDuplicate(existing, cand)) ||
      extraDistinctSegments.some(existing => areSegmentsRelatedDuplicate(existing, cand));
    if (!alreadyRepresented) {
      extraDistinctSegments.push(cand);
    }
  }

  if (extraDistinctSegments.length === 0) {
    return first;
  }

  return `${first}${CONFLICT_DIVIDER}${extraDistinctSegments.join(CONFLICT_DIVIDER)}`;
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
    mergedText = deduplicateConflictMarkers(localTextNewer ? localDiary.text : remoteDiary.text);
  } else if (localDiary.textUpdatedAt && remoteDiary.textUpdatedAt && localDiary.textUpdatedAt === remoteDiary.textUpdatedAt) {
    mergedText = deduplicateConflictMarkers(localTextNewer ? localDiary.text : remoteDiary.text);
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

  const rawMergedNotes = !localHasPendingEdits || notesSequentialLineage
    ? localNotesNewer
      ? (localSheet.notes ?? remoteSheet.notes)
      : (remoteSheet.notes ?? localSheet.notes)
    : mergeDistinctText(localSheet.notes, remoteSheet.notes, localNotesNewer);
  const mergedNotes = rawMergedNotes !== undefined ? deduplicateConflictMarkers(rawMergedNotes) : undefined;

  // Diary field
  const mergedDiary = localHasPendingEdits
    ? mergeDiaryEntries(localSheet.diary, remoteSheet.diary, localUpdatedAt, remoteUpdatedAt)
    : remoteSheet.diary && localSheet.diary
    ? {
        ...remoteSheet.diary,
        text: deduplicateConflictMarkers(remoteSheet.diary.text),
        photos: dedupePhotos(
          [...(remoteSheet.diary.photos || [])],
          new Set(remoteSheet.diary.deletedPhotoIds || [])
        ),
      }
    : remoteSheet.diary
    ? { ...remoteSheet.diary, text: deduplicateConflictMarkers(remoteSheet.diary.text) }
    : localSheet.diary
    ? { ...localSheet.diary, text: deduplicateConflictMarkers(localSheet.diary.text) }
    : undefined;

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
      recordToSave: { ...cleanDaySheetConflictMarkers(remote), synced: 1 },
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
    return cleanDaySheetConflictMarkers(incoming);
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
    const cleanRemote = isDayRecord(remote) ? (cleanDaySheetConflictMarkers(remote) as unknown as T) : remote;
    return {
      recordToSave: { ...cleanRemote, synced: 1 },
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
