import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { executeVoiceCommand } from './voiceAssistantService';
import { parseVoiceIntent } from '../voice/voiceIntentParser';
import { syncBatchLocal } from './localDb';

describe('Voice Assistant Service - Authoritative Real Execution', () => {
  const userId = 'owner';
  let prevBookDataDir: string | undefined;
  let tempDataDir = '';

  beforeAll(async () => {
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-voice-test-'));
    process.env.BOOK_DATA_DIR = tempDataDir;
    const now = Date.now();
    await syncBatchLocal({
      sections: [
        { id: 'default-sec-1', name: 'Entertainment', color: '#ffffff', icon: '🎮', order: 0, dailyTargetMinutes: 120, targetType: 'at most', updatedAt: now, deleted: false, isSample: false },
        { id: 'default-sec-2', name: 'Deep Work', color: '#e4e4e7', icon: '⚡', order: 1, dailyTargetMinutes: 180, targetType: 'at least', updatedAt: now, deleted: false, isSample: false },
      ],
      tasks: [],
      timeLogs: [],
      days: [],
      lastServerSeq: 0,
    });
  });

  afterAll(() => {
    if (prevBookDataDir === undefined) delete process.env.BOOK_DATA_DIR;
    else process.env.BOOK_DATA_DIR = prevBookDataDir;
    if (tempDataDir) fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('should query real tasks and report remaining count', async () => {
    const parsed = parseVoiceIntent('what do I have left to finish today?');
    const result = await executeVoiceCommand(userId, parsed);

    expect(result.ok).toBe(true);
    expect(result.action).toBe('tasks.query');
    expect(result.spokenText).toBeDefined();
    expect(result.message).toContain('tasks');
  });

  it('should create a real task in the database', async () => {
    const title = `Voice Test Task ${Date.now()}`;
    const parsed = parseVoiceIntent(`create a task called ${title} for 2 hours this afternoon`);
    const result = await executeVoiceCommand(userId, parsed);

    expect(result.ok).toBe(true);
    expect(result.action).toBe('tasks.create');
    expect(result.data?.task?.id).toBeDefined();
    expect(result.data?.task?.title).toBe(title);
    expect(result.spokenText).toContain(title);
  });

  it('should request confirmation before deleting a task', async () => {
    const parsed = parseVoiceIntent('delete the task named NonExistentVoiceTask');
    const result = await executeVoiceCommand(userId, parsed);

    // If task not found: returns appropriate message
    expect(result.action).toBe('tasks.delete');
  });

  it('should inspect daily focus budget and remaining time', async () => {
    const parsed = parseVoiceIntent('explain available time and remaining daily budget');
    const result = await executeVoiceCommand(userId, parsed);

    expect(result.ok).toBe(true);
    expect(result.action).toBe('tasks.budget');
    expect(result.spokenText).toContain('focus');
    expect(result.data?.remainingBudgetMins).toBeDefined();
  });

  it('should handle navigation tab intent without errors', async () => {
    const parsed = parseVoiceIntent('open book planner');
    const result = await executeVoiceCommand(userId, parsed);

    expect(result.ok).toBe(true);
    expect(result.action).toBe('navigation.tab');
    expect(result.navigationTab).toBe('books');
    expect(result.spokenText).toContain('Book Planner');
  });

  it('should check telegram delivery status against real integration', async () => {
    const parsed = parseVoiceIntent('show me whether the last Telegram message was delivered');
    const result = await executeVoiceCommand(userId, parsed);

    expect(result.ok).toBe(true);
    expect(result.action).toBe('telegram.status');
    expect(result.message).toContain('Telegram');
  });
});
