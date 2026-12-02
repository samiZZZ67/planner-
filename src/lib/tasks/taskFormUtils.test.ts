import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Section } from '@/types';
import {
  calculateTimeSlotMinutes,
  parseNaturalDurationMinutes,
  pickDefaultSection,
  resolveSectionFromList,
  resolveTaskDurationMinutes,
} from './taskFormUtils';
import { handleFallbackNaturalLanguage } from '@/lib/server/ai/copilot';
import { validateAndCleanAIPlan } from '@/lib/server/ai/validator';
import { syncBatchLocal } from '@/lib/server/localDb';
import { createTaskInDb, deleteTaskInDb, updateTaskInDb } from '@/lib/server/tasks';
import { BookPlannerScreen } from '@/components/Books/BookPlannerScreen';
import { AddTaskScreen } from '@/components/AddTask/AddTaskScreen';

const DEFAULT_ORDER_SECTIONS: Section[] = [
  {
    id: 'default-sec-1',
    name: 'Entertainment',
    color: '#7D9779',
    icon: '🎮',
    order: 0,
    dailyTargetMinutes: 120,
    targetType: 'at most',
    updatedAt: 1000,
    deleted: false,
    isSample: false,
  },
  {
    id: 'default-sec-2',
    name: 'Deep Work',
    color: '#3E593B',
    icon: '⚡',
    order: 1,
    dailyTargetMinutes: 180,
    targetType: 'at least',
    updatedAt: 1000,
    deleted: false,
    isSample: false,
  },
  {
    id: 'default-sec-3',
    name: 'Learning',
    color: '#4F6B4B',
    icon: '📚',
    order: 2,
    dailyTargetMinutes: 60,
    targetType: 'at least',
    updatedAt: 1000,
    deleted: false,
    isSample: false,
  },
];

describe('Task categorization & duration preservation', () => {
  it('prefers Deep Work over Entertainment when picking a default category', () => {
    expect(pickDefaultSection(DEFAULT_ORDER_SECTIONS)?.id).toBe('default-sec-2');

    const customFocusOnly = DEFAULT_ORDER_SECTIONS.filter(s => s.id !== 'default-sec-2');
    expect(pickDefaultSection(customFocusOnly)?.id).toBe('default-sec-3');
  });

  it('resolves Deep Work accurately across sectionId, section, category, and sectionName', () => {
    expect(resolveSectionFromList(DEFAULT_ORDER_SECTIONS, { section: 'deep work' })?.id).toBe('default-sec-2');
    expect(resolveSectionFromList(DEFAULT_ORDER_SECTIONS, { category: 'Deep Work' })?.id).toBe('default-sec-2');
    expect(resolveSectionFromList(DEFAULT_ORDER_SECTIONS, { sectionId: 'Deep Work' })?.id).toBe('default-sec-2');
    expect(resolveSectionFromList(DEFAULT_ORDER_SECTIONS, { sectionName: 'Deep Work category' })?.id).toBe('default-sec-2');
    expect(resolveSectionFromList(DEFAULT_ORDER_SECTIONS, { category: 'Unknown Category' })).toBeUndefined();
  });

  it('preserves a 200-minute input and supports overnight time slots instead of reverting to 25', () => {
    expect(
      resolveTaskDurationMinutes({
        explicitMinutes: '200',
        fallbackMinutes: 25,
      })
    ).toBe(200);

    expect(
      resolveTaskDurationMinutes({
        startTime: '09:00',
        endTime: '',
        explicitMinutes: '200',
        fallbackMinutes: 25,
      })
    ).toBe(200);

    expect(
      resolveTaskDurationMinutes({
        startTime: '14:00',
        endTime: '',
        explicitMinutes: '',
        existingMinutes: 200,
        fallbackMinutes: 25,
      })
    ).toBe(200);

    expect(calculateTimeSlotMinutes('22:00', '01:20')).toBe(200);
    expect(calculateTimeSlotMinutes('09:00', '12:20')).toBe(200);
  });

  it('parses arbitrary natural language durations such as 200 minutes', () => {
    expect(parseNaturalDurationMinutes('200 minutes')).toBe(200);
    expect(parseNaturalDurationMinutes('3 hours 20 minutes')).toBe(200);

    const parsed = handleFallbackNaturalLanguage(
      'Add a new task called System Design under Deep Work for 200 minutes',
      {
        currentDate: '2026-12-02',
        sections: DEFAULT_ORDER_SECTIONS,
        todayTasks: [],
      }
    );

    expect(parsed.actions).toHaveLength(1);
    expect(parsed.actions[0].params.section).toBe('Deep Work');
    expect(parsed.actions[0].params.scheduledMinutes).toBe(200);
  });

  it('keeps Deep Work category in validateAndCleanAIPlan when AI returns section name', () => {
    const rawJson = JSON.stringify({
      rationale: 'Focus block',
      recommendations: [],
      conflicts: [],
      proposedTasks: [
        {
          title: 'Write Compiler Pass',
          startTime: '09:00',
          endTime: '12:20',
          sectionId: 'Deep Work',
          priority: 'High',
        },
      ],
    });

    const result = validateAndCleanAIPlan(rawJson, 8, DEFAULT_ORDER_SECTIONS, []);
    expect(result.proposedTasks).toHaveLength(1);
    expect(result.proposedTasks[0].sectionId).toBe('default-sec-2');
    expect(result.proposedTasks[0].scheduledMinutes).toBe(200);
  });
});

describe('Server task DB categorization and duration preservation', () => {
  let prevBookDataDir: string | undefined;
  let tempDataDir = '';

  beforeAll(async () => {
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-cat-dur-test-'));
    process.env.BOOK_DATA_DIR = tempDataDir;
    await syncBatchLocal({
      sections: DEFAULT_ORDER_SECTIONS,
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

  it('creates and updates tasks under Deep Work with 200 minutes intact', async () => {
    const created = await createTaskInDb({
      title: 'Deep Focus Architecture',
      category: 'Deep Work',
      date: '2026-12-02',
      scheduledMinutes: 200,
    });

    expect(created.ok).toBe(true);
    expect(created.task?.sectionId).toBe('default-sec-2');
    expect(created.task?.scheduledMinutes).toBe(200);
    expect(created.task?.estimatedMinutes).toBe(200);

    const updated = await updateTaskInDb(
      created.task!.id,
      { category: 'Learning', estimatedMinutes: 200 },
      '2026-12-02'
    );
    expect(updated.ok).toBe(true);
    expect(updated.task?.sectionId).toBe('default-sec-3');
    expect(updated.task?.scheduledMinutes).toBe(200);
    expect(updated.task?.estimatedMinutes).toBe(200);

    await deleteTaskInDb(created.task!.id, '2026-12-02');
  });
});

describe('AddTaskScreen & BookPlannerScreen UI contracts', () => {
  it('renders well-padded Add Book toggle button and omits Edit button in Books tab markup and CSS', () => {
    const html = renderToStaticMarkup(React.createElement(BookPlannerScreen));
    expect(html).toContain('Add Book');
    expect(html).toContain('Expand Add Book form');
    expect(html).not.toContain('Edit this book');

    const tsxSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/Books/BookPlannerScreen.tsx'),
      'utf8'
    );
    expect(tsxSource).not.toMatch(/>\s*Edit\s*<\/button>/);
    expect(tsxSource).toContain('styles.bookDisclosure');
    expect(tsxSource).toContain('styles.addBookToggle');
    expect(tsxSource).toContain('styles.formGridTwo');
    expect(tsxSource).toContain('styles.bookInput');

    const cssSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/Books/BookPlannerScreen.module.css'),
      'utf8'
    );
    expect(cssSource).toMatch(/\.addBookToggle\s*\{[\s\S]*?padding:\s*10px\s+20px/);
    expect(cssSource).toMatch(/\.addBookHeader\s*\{[\s\S]*?padding:\s*20px\s+24px/);
    expect(cssSource).toMatch(/\.addBookForm\s*\{[\s\S]*?padding:\s*22px\s+24px\s+26px/);
    expect(cssSource).toMatch(/\.formGridTwo[\s\S]*?minmax\(0,\s*1fr\)/);

    const nextConfigSource = fs.readFileSync(
      path.join(process.cwd(), 'next.config.ts'),
      'utf8'
    );
    expect(nextConfigSource).toContain('\\.module\\.css$');
  });

  it('uses functional state updater in AddTaskScreen so polling does not reset category to Entertainment', () => {
    const addTaskMarkup = renderToStaticMarkup(
      React.createElement(AddTaskScreen, {
        currentDate: '2026-12-02',
        onChangeDate: () => {},
        isPhone: false,
      })
    );
    expect(addTaskMarkup).toContain('Task title');

    const addTaskSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/AddTask/AddTaskScreen.tsx'),
      'utf8'
    );
    expect(addTaskSource).toContain('setSectionId(prev =>');
    expect(addTaskSource).toContain('add-task-duration-minutes');
    expect(addTaskSource).toContain('TIME SLOT (min)');
  });
});
