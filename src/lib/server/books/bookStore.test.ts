import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPageRecord, BookRecord } from '@/lib/books/types';

let temporaryDirectory = '';
let previousBookDataDir: string | undefined;

afterEach(async () => {
  if (temporaryDirectory) await fs.rm(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = '';
  if (previousBookDataDir === undefined) delete process.env.BOOK_DATA_DIR;
  else process.env.BOOK_DATA_DIR = previousBookDataDir;
  previousBookDataDir = undefined;
  vi.resetModules();
});

describe('book extraction persistence', () => {
  it('persists page text and PDF page references, scoped to the owning user', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'nightplanner-books-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();
    const store = await import('../books');
    const now = Date.now();
    const book: BookRecord = {
      id: 'book-1', userId: 'owner-1', title: 'Exact Text', author: 'Author', metadata: '',
      originalFilename: 'source.pdf', storedFilename: 'book-1.pdf', fileSize: 5,
      startPage: 20, endPage: 21, durationDays: 2, startDate: '2026-01-01', studyMinutes: 60, postingTime: '08:00', timezone: 'Africa/Nairobi', currentPage: 20,
      status: 'draft', extractionStatus: 'processing', extractionMessage: '', createdAt: now, updatedAt: now,
    };
    const exactText = 'Do not change this wording, punctuation, or spacing.\nNext paragraph.';
    await store.saveBook(book, new Uint8Array([37, 80, 68, 70, 45]));
    const pages: BookPageRecord[] = [
      { bookId: book.id, pdfPage: 20, text: exactText, method: 'markdown', confidence: null, warnings: [], requiresReview: false, reviewedByUser: true, updatedAt: now },
      { bookId: book.id, pdfPage: 21, text: 'Scanned words are an OCR estimate.', method: 'hybrid', confidence: null, warnings: [], requiresReview: false, reviewedByUser: true, updatedAt: now },
    ];
    await store.saveBookPages(book, pages);

    expect((await store.listBookPages('owner-1', book.id, 20, 20)).map(page => [page.pdfPage, page.text])).toEqual([[20, exactText]]);
    expect(await store.listBookPages('other-user', book.id)).toEqual([]);
    expect(await fs.readFile(path.join(temporaryDirectory, 'books', 'book-1.pdf'))).toEqual(Buffer.from([37, 80, 68, 70, 45]));
  });

  it('restores PDF file, Markdown document, and extracted assets from database when ephemeral disk files are deleted', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'nightplanner-books-restore-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();

    const fakeBookFiles = new Map<string, string>();
    const fakeMarkdown = new Map<string, { markdown: string; bookJson: any; manifest: any; updatedAt: number }>();
    const fakeAssets = new Map<string, { mimeType: string; b64: string }>();
    const fakeBooks = new Map<string, any>();
    const fakePages = new Map<string, any>();

    const fakeSql = Object.assign(async (strings: TemplateStringsArray, ...values: any[]) => {
      const query = strings.join('?');
      if (query.includes('CREATE TABLE') || query.includes('CREATE INDEX') || query.includes('ALTER TABLE')) {
        return [];
      }
      if (query.includes('INSERT INTO books')) {
        const id = values[0];
        const data = typeof values[2] === 'string' ? JSON.parse(values[2]) : values[2];
        fakeBooks.set(id, data);
        return [];
      }
      if (query.includes('INSERT INTO book_files')) {
        fakeBookFiles.set(values[0], values[2]);
        return [];
      }
      if (query.includes('INSERT INTO book_markdown')) {
        fakeMarkdown.set(values[0], {
          markdown: values[2],
          bookJson: typeof values[3] === 'string' ? JSON.parse(values[3]) : values[3],
          manifest: typeof values[4] === 'string' ? JSON.parse(values[4]) : values[4],
          updatedAt: Number(values[5]),
        });
        return [];
      }
      if (query.includes('DELETE FROM book_assets WHERE book_id =')) {
        const prefix = `${values[0]}:`;
        for (const key of fakeAssets.keys()) {
          if (key.startsWith(prefix)) fakeAssets.delete(key);
        }
        return [];
      }
      if (query.includes('INSERT INTO book_assets')) {
        fakeAssets.set(`${values[0]}:${values[2]}`, {
          mimeType: values[3],
          b64: values[4],
        });
        return [];
      }
      if (query.includes('SELECT data FROM books WHERE id =')) {
        const book = fakeBooks.get(values[0]);
        return book ? [{ data: book }] : [];
      }
      if (query.includes('SELECT encode(data, \'base64\') AS data_base64') && query.includes('FROM book_files')) {
        const b64 = fakeBookFiles.get(values[0]);
        return b64 ? [{ data_base64: b64 }] : [];
      }
      if (query.includes('SELECT markdown, book_json, manifest, updated_at') && query.includes('FROM book_markdown')) {
        const row = fakeMarkdown.get(values[0]);
        return row ? [{ markdown: row.markdown, book_json: row.bookJson, manifest: row.manifest, updated_at: row.updatedAt }] : [];
      }
      if (query.includes('SELECT asset_path FROM book_assets')) {
        const prefix = `${values[0]}:`;
        return Array.from(fakeAssets.keys())
          .filter(k => k.startsWith(prefix))
          .map(k => ({ asset_path: k.slice(prefix.length) }));
      }
      if (query.includes('SELECT mime_type, encode(data, \'base64\') AS data_base64') && query.includes('FROM book_assets')) {
        const entry = fakeAssets.get(`${values[0]}:${values[2]}`);
        return entry ? [{ mime_type: entry.mimeType, data_base64: entry.b64 }] : [];
      }
      if (query.includes('SELECT book_id, pdf_page, text')) {
        const pageRecord = fakePages.get(`${values[0]}:${values[2]}`);
        return pageRecord ? [{
          book_id: pageRecord.bookId,
          pdf_page: pageRecord.pdfPage,
          text: pageRecord.text,
          method: pageRecord.method,
          confidence: pageRecord.confidence,
          warnings: pageRecord.warnings,
          requires_review: pageRecord.requiresReview,
          reviewed_by_user: pageRecord.reviewedByUser,
          updated_at: pageRecord.updatedAt,
        }] : [];
      }
      return [];
    }, {});

    vi.doMock('../neon', () => ({
      getDb: () => fakeSql,
    }));

    const store = await import('../books');
    const now = Date.now();
    const book: BookRecord = {
      id: 'book-restore-1', userId: 'owner-restore', title: 'Permanent Storage Book', author: 'Author', metadata: '',
      originalFilename: 'restore.pdf', storedFilename: 'book-restore-1.pdf', fileSize: 8,
      startPage: 1, endPage: 1, durationDays: 1, startDate: '2026-01-01', studyMinutes: 30, postingTime: '08:00', timezone: 'UTC', currentPage: 1,
      status: 'draft', extractionStatus: 'processing', extractionMessage: '', createdAt: now, updatedAt: now,
    };
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]); // %PDF-1.4
    await store.saveBook(book, pdfBytes);

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pageRecord: BookPageRecord = {
      bookId: book.id,
      pdfPage: 1,
      text: '# Chapter 1\n\nRestored markdown body\n\n![figure p1](images/fig_p0001_01.png)',
      method: 'markdown',
      confidence: null,
      warnings: [],
      requiresReview: false,
      reviewedByUser: true,
      updatedAt: now,
    };
    fakePages.set(`${book.id}:1`, pageRecord);

    await store.saveBookMarkdownExtraction(book, {
      markdown: `<!-- page 1 -->\n\n${pageRecord.text}`,
      bookJson: { pages: [{ page: 1 }] },
      manifest: { pages_processed: 1 },
      assets: [{ assetPath: 'images/fig_p0001_01.png', mimeType: 'image/png', byteSize: pngBytes.byteLength, data: pngBytes }],
      pages: [pageRecord],
    });

    expect(fakeBookFiles.has(book.id)).toBe(true);
    expect(fakeMarkdown.has(book.id)).toBe(true);
    expect(fakeAssets.has(`${book.id}:images/fig_p0001_01.png`)).toBe(true);

    // Wipe disk directory to simulate ephemeral container restart
    const diskPdfPath = path.join(temporaryDirectory, 'books', book.storedFilename);
    const extractedDir = path.join(temporaryDirectory, 'books', book.id, 'extracted');
    await fs.rm(diskPdfPath, { force: true });
    await fs.rm(extractedDir, { recursive: true, force: true });
    expect(await fs.stat(diskPdfPath).catch(() => null)).toBeNull();
    expect(await fs.stat(extractedDir).catch(() => null)).toBeNull();

    const restoredPdfPath = await store.getBookPdfPath('owner-restore', book.id);
    expect(restoredPdfPath).toBe(diskPdfPath);
    expect(await fs.readFile(diskPdfPath)).toEqual(Buffer.from(pdfBytes));

    const restoredDoc = await store.getBookMarkdown('owner-restore', book.id);
    expect(restoredDoc?.markdown).toContain('# Chapter 1');
    expect(restoredDoc?.assetPaths).toEqual(['images/fig_p0001_01.png']);

    const restoredAsset = await store.getBookAsset('owner-restore', book.id, 'images/fig_p0001_01.png');
    expect(restoredAsset?.mimeType).toBe('image/png');
    expect(restoredAsset?.bytes).toEqual(pngBytes);
  });
});
