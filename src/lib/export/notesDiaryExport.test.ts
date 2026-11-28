import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Day, OfflineMediaItem } from '@/types';
import { buildPdfFromJpegPages } from './pdfBuilder';
import {
  buildDiaryPrintHtml,
  buildNotesPrintHtml,
  extractChronologicalDiaryDays,
  extractChronologicalNotesDays,
} from './notesDiaryExport';
import { parseRichTextToLines, renderRichTextToSafeHtml, stripRichTextToPlain } from './richTextTokens';

vi.mock('@/lib/db', () => ({
  db: {
    days: { toArray: async () => [] },
    offlineMedia: { toArray: async () => [] },
  },
}));

vi.mock('@/lib/sync/syncEngine', () => ({
  syncEngine: {
    subscribeRemoteChanges: () => () => {},
    notifyLocalMutation: () => {},
  },
}));

vi.mock('@/lib/api/apiClient', () => ({
  apiFetch: vi.fn(async () => ({ ok: false })),
}));

function makeDay(overrides: Partial<Day> & { date: string }): Day {
  const { date, ...rest } = overrides;
  return {
    id: date,
    date,
    freeHours: 6,
    review: { worked: '', blocked: '', change: '' },
    sheetData: {},
    updatedAt: 1000,
    deleted: false,
    isSample: false,
    ...rest,
  };
}

describe('Rich text tokenizer & safe HTML renderer', () => {
  it('preserves bold, underline, strikethrough, colors, highlights, line breaks, and strips scripts', () => {
    const html =
      '<div><b>Focus</b> <span style="color:#DC2626">Urgent</span> <span style="color:#FFFFFF">White</span></div>' +
      '<div><u>Plan</u> <s>Old</s> <mark>Key Point</mark></div>' +
      '<script>alert("xss")</script>plain&nbsp;&amp;&nbsp;done';

    const lines = parseRichTextToLines(html);
    expect(lines.length).toBe(3);

    const flatText = stripRichTextToPlain(html);
    expect(flatText).toContain('Focus Urgent White');
    expect(flatText).toContain('Plan Old Key Point');
    expect(flatText).toContain('plain & done');
    expect(flatText).not.toContain('alert("xss")');

    const safeHtml = renderRichTextToSafeHtml(html);
    expect(safeHtml).toContain('<strong>Focus</strong>');
    expect(safeHtml).toContain('color:#DC2626');
    expect(safeHtml).toContain('background-color:#2F472D');
    expect(safeHtml).toContain('<u>Plan</u>');
    expect(safeHtml).toContain('<s>Old</s>');
    expect(safeHtml).toContain('background-color:#FEF08A');
    expect(safeHtml).not.toContain('<script');
  });
});

describe('Pure PDF 1.4 binary builder', () => {
  it('builds a valid multi-page PDF with exact byte-offset xref table and page count', () => {
    const fakeJpegA = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const fakeJpegB = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0xff, 0xd9]);

    const pdf = buildPdfFromJpegPages([
      { widthPx: 1240, heightPx: 1754, jpegBytes: fakeJpegA },
      { widthPx: 1240, heightPx: 1754, jpegBytes: fakeJpegB },
    ]);

    const ascii = Buffer.from(pdf).toString('latin1');
    expect(ascii.startsWith('%PDF-1.4\n')).toBe(true);
    expect(ascii.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(ascii).toContain('/Type /Pages /Kids [ 3 0 R 6 0 R ] /Count 2');
    expect(ascii).toContain('/Filter /DCTDecode /Length 8');
    expect(ascii).toContain('/Filter /DCTDecode /Length 9');

    // Verify every xref offset points cleanly to `<objId> 0 obj`
    const xrefIdx = ascii.indexOf('xref\n');
    const xrefLines = ascii.slice(xrefIdx).split('\n');
    expect(xrefLines[1]).toBe('0 9');
    expect(xrefLines[2]).toBe('0000000000 65535 f ');
    for (let objId = 1; objId <= 8; objId++) {
      const entry = xrefLines[2 + objId];
      const offset = Number(entry.slice(0, 10));
      expect(ascii.slice(offset, offset + 12)).toContain(`${objId} 0 obj`);
    }
  });
});

describe('Chronological Notes & Diary strict separation', () => {
  const sampleMedia: OfflineMediaItem[] = [
    {
      id: 'm1',
      operationId: 'op-1',
      targetType: 'diary_photo',
      targetDate: '2026-11-05',
      filename: 'morning-desk.jpg',
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      fileSize: 2048,
      status: 'pending',
      attempts: 0,
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'm2',
      operationId: 'op-2',
      targetType: 'diary_photo',
      targetDate: '2026-11-20',
      filename: 'sunset-walk.jpg',
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,/9j/4BBP',
      fileSize: 2048,
      uploadedUrl: 'https://res.cloudinary.com/demo/image/upload/sunset.jpg',
      status: 'uploaded',
      attempts: 1,
      createdAt: 2000,
      updatedAt: 2000,
    },
  ];

  const days: Day[] = [
    // Out-of-order input to test chronological sorting
    makeDay({
      date: '2026-11-20',
      sheetData: {
        notes: '<b>Latest day note</b>',
        diary: {
          date: '2026-11-20',
          text: 'Late diary entry <span style="color:#16A34A">feeling calm</span>',
          photos: [
            {
              id: 'p-remote',
              operationId: 'op-2',
              url: 'https://res.cloudinary.com/demo/image/upload/sunset.jpg',
              filename: 'sunset-walk.jpg',
              uploadedAt: 2000,
            },
            {
              id: 'p-removed',
              url: 'https://example.com/deleted.jpg',
              filename: 'deleted.jpg',
              uploadedAt: 2001,
            },
          ],
          deletedPhotoIds: ['p-removed'],
          createdAt: 2000,
          updatedAt: 2000,
        },
      },
    }),
    makeDay({
      date: '2026-11-01',
      review: {
        worked: '',
        blocked: '',
        change: '',
        obstacles: 'Morning noise',
        betterTomorrow: 'Start earlier',
      },
    }),
    makeDay({
      date: '2026-11-05',
      sheetData: {
        diary: {
          date: '2026-11-05',
          text: 'Offline diary day',
          photos: [
            {
              id: 'p-offline',
              operationId: 'op-1',
              url: 'offline-media://m1',
              filename: 'morning-desk.jpg',
              uploadedAt: 1000,
              pending: true,
            },
          ],
          createdAt: 1000,
          updatedAt: 1000,
        },
      },
    }),
    makeDay({
      date: '2026-11-03',
      deleted: true,
      sheetData: {
        notes: 'Should never export',
        diary: {
          date: '2026-11-03',
          text: 'Deleted diary',
          photos: [],
          createdAt: 1000,
          updatedAt: 1000,
        },
      },
    }),
  ];

  it('orders Notes strictly chronologically and excludes Diary entries and deleted days', () => {
    const notesDays = extractChronologicalNotesDays(days);
    expect(notesDays.map(d => d.date)).toEqual(['2026-11-01', '2026-11-20']);
    expect(notesDays[0].reflections.map(r => r.key)).toEqual(['obstacles', 'betterTomorrow']);
    expect(notesDays[1].quickNoteHtml).toContain('Latest day note');

    const notesPrint = buildNotesPrintHtml(days);
    expect(notesPrint.indexOf('2026-11-01')).toBeLessThan(notesPrint.indexOf('2026-11-20'));
    expect(notesPrint).toContain('Morning noise');
    expect(notesPrint).toContain('Latest day note');
    expect(notesPrint).not.toContain('Offline diary day');
    expect(notesPrint).not.toContain('Late diary entry');
    expect(notesPrint).not.toContain('Should never export');
  });

  it('orders Diary entries chronologically, includes all active photos, and excludes Notes', () => {
    const diaryDays = extractChronologicalDiaryDays(days, sampleMedia);
    expect(diaryDays.map(d => d.date)).toEqual(['2026-11-05', '2026-11-20']);

    expect(diaryDays[0].photos).toHaveLength(1);
    expect(diaryDays[0].photos[0].primarySrc).toBe('data:image/jpeg;base64,/9j/4AAQ');

    expect(diaryDays[1].photos).toHaveLength(1);
    expect(diaryDays[1].photos[0].primarySrc).toBe('https://res.cloudinary.com/demo/image/upload/sunset.jpg');
    expect(diaryDays[1].photos[0].fallbackDataUrl).toBe('data:image/jpeg;base64,/9j/4BBP');

    const diaryPrint = buildDiaryPrintHtml(days, sampleMedia);
    expect(diaryPrint.indexOf('2026-11-05')).toBeLessThan(diaryPrint.indexOf('2026-11-20'));
    expect(diaryPrint).toContain('morning-desk.jpg');
    expect(diaryPrint).toContain('sunset-walk.jpg');
    expect(diaryPrint).toContain('data:image/jpeg;base64,/9j/4AAQ');
    expect(diaryPrint).not.toContain('deleted.jpg');
    expect(diaryPrint).not.toContain('Morning noise');
    expect(diaryPrint).not.toContain('Latest day note');
  });

  it('renders separate Notes and Diary PDF/Print controls inside SettingsScreen', async () => {
    const { SettingsScreen } = await import('@/components/Settings/SettingsScreen');
    const html = renderToStaticMarkup(React.createElement(SettingsScreen));
    expect(html).toContain('DOWNLOAD NOTES &amp; DIARY (PDF &amp; PRINT)');
    expect(html).toContain('Notes Section');
    expect(html).toContain('Diary Section');
    expect(html).toContain('Download Notes PDF');
    expect(html).toContain('Download Diary PDF');
    expect(html).toContain('Print');
    expect(html).toContain('Export JSON');
  });
});
