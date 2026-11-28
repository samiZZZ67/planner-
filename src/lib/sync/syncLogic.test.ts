import { describe, it, expect } from 'vitest';
import {
  resolveRecordConflict,
  mergeServerChanges,
  mergeServerDayRecord,
  deduplicateConflictMarkers,
  calculateBackoffDelay,
  type SyncableRecord,
} from './syncLogic';
import type { Day } from '@/types';

type TestRecord = SyncableRecord & { title: string };

describe('Sync Logic Tests', () => {
  describe('Conflict Resolution (Newest updatedAt wins)', () => {
    it('should let incoming remote record win when remote is newer than local', () => {
      const localTask: TestRecord = {
        id: 'task-1',
        title: 'Draft Task Title',
        updatedAt: 1000,
        deleted: false,
        synced: 1,
      };

      const remoteTask: TestRecord = {
        id: 'task-1',
        title: 'Updated Task Title on PC',
        updatedAt: 2000,
        deleted: false,
      };

      const result = resolveRecordConflict(localTask, remoteTask);
      expect(result.source).toBe('remote');
      expect(result.recordToSave.title).toBe('Updated Task Title on PC');
      expect(result.recordToSave.synced).toBe(1);
    });

    it('should keep local unsynced record when local is strictly newer than remote', () => {
      const localTask: TestRecord = {
        id: 'task-2',
        title: 'Edited on Phone Offline',
        updatedAt: 5000,
        deleted: false,
        synced: 0, // Unsynced local edit
      };

      const remoteTask: TestRecord = {
        id: 'task-2',
        title: 'Older Server Version',
        updatedAt: 4000,
        deleted: false,
      };

      const result = resolveRecordConflict(localTask, remoteTask);
      expect(result.source).toBe('local');
      expect(result.recordToSave.title).toBe('Edited on Phone Offline');
      expect(result.recordToSave.synced).toBe(0);
    });

    it('should insert brand new remote record if local does not have it yet', () => {
      const remoteTask: TestRecord = {
        id: 'task-3',
        title: 'Brand New Task from PC',
        updatedAt: 3000,
        deleted: false,
      };

      const result = resolveRecordConflict(undefined, remoteTask);
      expect(result.source).toBe('remote');
      expect(result.recordToSave.id).toBe('task-3');
      expect(result.recordToSave.synced).toBe(1);
    });
  });

  describe('Soft Delete Propagation', () => {
    it('should apply soft delete when remote record is deleted and newer', () => {
      const localTask: TestRecord = {
        id: 'task-4',
        title: 'Active Task',
        updatedAt: 1000,
        deleted: false,
        synced: 1,
      };

      const remoteDeletedTask: TestRecord = {
        id: 'task-4',
        title: 'Active Task',
        updatedAt: 2500,
        deleted: true, // soft-deleted on another client
      };

      const result = resolveRecordConflict(localTask, remoteDeletedTask);
      expect(result.source).toBe('remote');
      expect(result.recordToSave.deleted).toBe(true);
      expect(result.recordToSave.updatedAt).toBe(2500);
    });

    it('should keep local resurrected/updated task if local updatedAt is newer than remote delete', () => {
      const localTask: TestRecord = {
        id: 'task-5',
        title: 'Re-activated Task',
        updatedAt: 4000,
        deleted: false,
        synced: 0,
      };

      const remoteDeletedTask: TestRecord = {
        id: 'task-5',
        title: 'Task deleted earlier',
        updatedAt: 3000,
        deleted: true,
      };

      const result = resolveRecordConflict(localTask, remoteDeletedTask);
      expect(result.source).toBe('local');
      expect(result.recordToSave.deleted).toBe(false);
    });
  });

  describe('Batch Merging & Idempotence', () => {
    it('merging the same remote records multiple times produces identical state without duplicates', () => {
      const localRecords: TestRecord[] = [
        { id: '1', title: 'Task 1', updatedAt: 1000, deleted: false, synced: 1 },
      ];

      const remoteChanges: TestRecord[] = [
        { id: '1', title: 'Task 1 Updated', updatedAt: 2000, deleted: false },
        { id: '2', title: 'Task 2 New', updatedAt: 2000, deleted: false },
      ];

      const pass1 = mergeServerChanges(localRecords, remoteChanges);
      expect(pass1.merged).toHaveLength(2);
      expect(pass1.merged.find(r => r.id === '1')?.title).toBe('Task 1 Updated');

      // Second identical sync pass (retrying)
      const pass2 = mergeServerChanges(pass1.merged, remoteChanges);
      expect(pass2.merged).toHaveLength(2);
      expect(pass2.merged.find(r => r.id === '1')?.title).toBe('Task 1 Updated');
      expect(pass2.merged.find(r => r.id === '2')?.title).toBe('Task 2 New');
    });
  });

  describe('Retry Backoff Logic', () => {
    it('exponentially increases delay up to a max limit', () => {
      const delay0 = calculateBackoffDelay(0, 3000, 60000);
      const delay1 = calculateBackoffDelay(1, 3000, 60000);
      const delay2 = calculateBackoffDelay(2, 3000, 60000);
      const delay10 = calculateBackoffDelay(10, 3000, 60000);

      expect(delay0).toBe(3000);
      expect(delay1).toBe(6000);
      expect(delay2).toBe(12000);
      expect(delay10).toBe(60000); // capped at max
    });
  });

  describe('Diary & Note Sync Conflict Regression (No Repeated Self-Duplicates)', () => {
    it('never appends [Other device edit] when editing or fixing typos in existing diary text or adding photos', () => {
      const serverExisting: Day = {
        id: '2026-11-28',
        date: '2026-11-28',
        freeHours: 8,
        review: { worked: '', blocked: '', change: '' },
        sheetData: {
          notes: 'My separate day notes',
          notesUpdatedAt: 1000,
          diary: {
            date: '2026-11-28',
            text: 'Today was a devastating date at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19',
            textUpdatedAt: 1000,
            photos: [],
            createdAt: 1000,
            updatedAt: 1000,
          },
        },
        updatedAt: 1000,
        deleted: false,
        isSample: false,
      };

      // Even if textBaseUpdatedAt is absent or contentEditable wrapped HTML tags and user fixed a word in the middle:
      const localEdited: Day = {
        ...serverExisting,
        sheetData: {
          diary: {
            date: '2026-11-28',
            text: '<div>Today was a devastating day at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19</div>',
            textUpdatedAt: 2000,
            photos: [
              { id: 'p1', url: 'https://res.cloudinary.com/demo/photo.jpg', filename: 'photo.jpg', uploadedAt: 2000 },
            ],
            createdAt: 1000,
            updatedAt: 2000,
          },
        },
        updatedAt: 2000,
        synced: 0,
      };

      const merged = mergeServerDayRecord(serverExisting, localEdited);
      expect(merged.sheetData?.diary?.text).toBe(localEdited.sheetData!.diary!.text);
      expect(merged.sheetData?.diary?.text).not.toContain('[Other device edit]');
      // Notes stay completely separate and preserved without mixing into diary
      expect(merged.sheetData?.notes).toBe('My separate day notes');
      expect(merged.sheetData?.diary?.photos).toHaveLength(1);
    });

    it('cleans up historical repeated [Other device edit] blocks while preserving genuinely distinct edits', () => {
      const corruptedDiary =
        'Today was  a devastating date at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19\n\n\n\n' +
        '--- [\n\n\n--- [Other device edit] ---\n' +
        'Today was  a devastating date at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19\n\n\n' +
        '--- [Other device edit] ---\n' +
        'Today was  a devastating date at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19\n\n-- 19\n\n' +
        '--- [Other device edit] ---\n' +
        'Today was  a devastating date at the start but took a great lesson at the end i successfully finished my projects. today is hdar 19';

      const cleaned = deduplicateConflictMarkers(corruptedDiary);
      expect(cleaned).not.toContain('[Other device edit]');
      expect(cleaned).not.toContain('--- [');
      expect(cleaned.match(/devastating date/g)?.length).toBe(1);

      const distinct = deduplicateConflictMarkers(
        'PC concurrent edit\n\n--- [Other device edit] ---\nMobile offline entry'
      );
      expect(distinct).toContain('PC concurrent edit');
      expect(distinct).toContain('Mobile offline entry');
    });
  });
});
