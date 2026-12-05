import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectBookFileFormat, getMimeTypeForBookFilename } from '@/lib/books/bookFileFormats';
import type { BookAssignmentRecord, BookRecord } from '@/lib/books/types';

let activeMockDb: unknown = null;

vi.mock('@/lib/server/auth', () => ({
  getSessionUser: vi.fn(async () => ({ userId: 'owner-test' })),
}));

vi.mock('@/lib/server/neon', () => ({
  getDb: () => activeMockDb,
}));

let tempDir = '';
let prevBookDataDir: string | undefined;

afterEach(async () => {
  activeMockDb = null;
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true });
    tempDir = '';
  }
  if (prevBookDataDir === undefined) delete process.env.BOOK_DATA_DIR;
  else process.env.BOOK_DATA_DIR = prevBookDataDir;
  prevBookDataDir = undefined;
  vi.resetModules();
});

function buildMinimalZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawData = Buffer.from(file.content, 'utf8');
    const compressed = zlib.deflateRawSync(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe('Book file format detection, diverse uploads, and Total Book Scheduler', () => {
  it('accepts BOM/offset PDFs, relaxed MIME types, and common book formats while rejecting invalid files', () => {
    // 1. UTF-8 BOM + wrapper whitespace before %PDF-
    const bomPdf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf, 0x0a, 0x20, 0x20]),
      Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF', 'ascii'),
    ]);
    const detectedBom = detectBookFileFormat('Scan.PDF', 'application/octet-stream', bomPdf);
    expect(detectedBom.ok).toBe(true);
    if (detectedBom.ok) {
      expect(detectedBom.format).toBe('pdf');
      expect(detectedBom.ext).toBe('pdf');
      expect(Buffer.from(detectedBom.normalizedBytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
    }

    // 2. Corrupt file claiming .pdf without header
    const badPdf = detectBookFileFormat('broken.pdf', 'application/pdf', Buffer.from('not a real pdf document'));
    expect(badPdf.ok).toBe(false);

    // 3. Markdown, TXT, HTML, EPUB, DOCX
    expect(detectBookFileFormat('notes.md', 'text/plain', Buffer.from('# Chapter 1\n\nBody text')).ok).toBe(true);
    expect(detectBookFileFormat('book.txt', '', Buffer.from('Plain text book body')).ok).toBe(true);
    expect(detectBookFileFormat('book.html', 'text/html', Buffer.from('<h1>Title</h1><p>Paragraph</p>')).ok).toBe(true);

    const fakeDocx = buildMinimalZip([
      {
        name: 'word/document.xml',
        content: '<w:document><w:body><w:p><w:r><w:t>Docx Content</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const detectedDocx = detectBookFileFormat(
      'chapter.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fakeDocx
    );
    expect(detectedDocx.ok).toBe(true);
    if (detectedDocx.ok) expect(detectedDocx.format).toBe('docx');

    expect(getMimeTypeForBookFilename('abc.epub')).toBe('application/epub+zip');
    expect(getMimeTypeForBookFilename('abc.pdf')).toBe('application/pdf');

    // 4. Reject binary image/executable pretending to be .txt
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(detectBookFileFormat('image.txt', 'text/plain', pngBytes).ok).toBe(false);
  });

  it('uploads and extracts DOCX, Markdown, and short BOM-offset PDFs cleanly with page clamping', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-book-formats-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const { POST: uploadBook } = await import('@/app/api/books/route');
    const { POST: extractBookRoute } = await import('@/app/api/books/[id]/extract/route');
    const { getBookMarkdown } = await import('@/lib/server/books');

    // A) Upload Markdown book with default endPage: 30 even though it only has 1 page
    const mdForm = new FormData();
    mdForm.set('pdf', new File(['# Deep Focus\n\nFirst lesson paragraph.'], 'Deep Focus.md', { type: 'text/markdown' }));
    mdForm.set('title', 'Deep Focus');
    mdForm.set('author', 'Cal');
    mdForm.set('startPage', '1');
    mdForm.set('endPage', '30');
    mdForm.set('currentPage', '1');
    mdForm.set('durationDays', '14');
    mdForm.set('startDate', '2026-12-06');
    mdForm.set('studyMinutes', '45');
    mdForm.set('postingTime', '08:00');
    mdForm.set('timezone', 'Africa/Addis_Ababa');

    const mdUploadRes = await uploadBook(new Request('http://localhost/api/books', { method: 'POST', body: mdForm }));
    expect(mdUploadRes.status).toBe(201);
    const mdUploadData = await mdUploadRes.json();
    expect(mdUploadData.book.storedFilename).toMatch(/\.md$/);
    expect(mdUploadData.book.endPage).toBe(1); // auto-clamped from 30 -> 1!

    const mdExtractRes = await extractBookRoute(
      new Request(`http://localhost/api/books/${mdUploadData.book.id}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      }),
      { params: Promise.resolve({ id: mdUploadData.book.id }) }
    );
    expect(mdExtractRes.status).toBe(200);
    const mdExtractData = await mdExtractRes.json();
    expect(mdExtractData.isComplete).toBe(true);
    const mdDoc = await getBookMarkdown('owner-test', mdUploadData.book.id);
    expect(mdDoc?.markdown).toContain('Deep Focus');

    // B) Upload real DOCX archive
    const docxZip = buildMinimalZip([
      {
        name: 'word/document.xml',
        content:
          '<w:document><w:body>' +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter One</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Extracted cleanly from Word DOCX without external deps.</w:t></w:r></w:p>' +
          '</w:body></w:document>',
      },
    ]);
    const docxForm = new FormData();
    docxForm.set('pdf', new File([new Uint8Array(docxZip)], 'Sample Book.docx', { type: 'application/octet-stream' }));
    docxForm.set('title', 'Sample Word Book');
    docxForm.set('author', 'Author B');
    docxForm.set('startPage', '1');
    docxForm.set('endPage', '10');
    docxForm.set('currentPage', '1');
    docxForm.set('durationDays', '5');
    docxForm.set('startDate', '2026-12-06');
    docxForm.set('studyMinutes', '30');
    docxForm.set('postingTime', '09:30');
    docxForm.set('timezone', 'Africa/Addis_Ababa');

    const docxUploadRes = await uploadBook(new Request('http://localhost/api/books', { method: 'POST', body: docxForm }));
    expect(docxUploadRes.status).toBe(201);
    const docxBook = (await docxUploadRes.json()).book as BookRecord;
    expect(docxBook.storedFilename).toMatch(/\.docx$/);
    expect(docxBook.endPage).toBe(1);

    const docxExtractRes = await extractBookRoute(
      new Request(`http://localhost/api/books/${docxBook.id}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      }),
      { params: Promise.resolve({ id: docxBook.id }) }
    );
    expect(docxExtractRes.status).toBe(200);
    const docxDoc = await getBookMarkdown('owner-test', docxBook.id);
    expect(docxDoc?.markdown).toContain('# Chapter One');
    expect(docxDoc?.markdown).toContain('Extracted cleanly from Word DOCX');
  });

  it('persists and restores files larger than 8 MB via Neon chunked storage fallback', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-book-chunks-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const chunks = new Map<string, string>();
    const booksMap = new Map<string, BookRecord>();
    const fakeSql = Object.assign(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join('?');
      if (q.includes('CREATE TABLE') || q.includes('CREATE INDEX') || q.includes('ALTER TABLE')) return [];
      if (q.includes('INSERT INTO books')) {
        booksMap.set(String(values[0]), JSON.parse(String(values[2])));
        return [];
      }
      if (q.includes('DELETE FROM book_file_chunks')) {
        for (const k of chunks.keys()) {
          if (k.startsWith(`${String(values[0])}:`)) chunks.delete(k);
        }
        return [];
      }
      if (q.includes('INSERT INTO book_file_chunks')) {
        chunks.set(`${String(values[0])}:${String(values[1])}`, String(values[2]));
        return [];
      }
      if (q.includes('SELECT data FROM books WHERE id =')) {
        const b = booksMap.get(String(values[0]));
        return b ? [{ data: b }] : [];
      }
      if (q.includes('FROM book_file_chunks')) {
        return Array.from(chunks.entries())
          .filter(([k]) => k.startsWith(`${String(values[0])}:`))
          .map(([k, dataB64]) => ({
            chunk_index: Number(k.split(':')[1]),
            data_base64: dataB64,
          }))
          .sort((a, b) => a.chunk_index - b.chunk_index);
      }
      return [];
    }, {});

    activeMockDb = fakeSql;
    const store = await import('@/lib/server/books');

    const now = Date.now();
    const bigSize = 9 * 1024 * 1024;
    const bigBytes = new Uint8Array(bigSize);
    bigBytes.set(Buffer.from('%PDF-1.5\n', 'ascii'), 0);
    bigBytes[bigSize - 1] = 0x42;

    const book: BookRecord = {
      id: 'big-book-1',
      userId: 'owner-test',
      title: 'Large PDF',
      author: 'Author',
      metadata: '',
      originalFilename: 'large.pdf',
      storedFilename: 'big-book-1.pdf',
      fileSize: bigSize,
      startPage: 1,
      endPage: 100,
      durationDays: 20,
      startDate: '2026-12-06',
      studyMinutes: 60,
      postingTime: '08:00',
      timezone: 'Africa/Addis_Ababa',
      currentPage: 1,
      status: 'draft',
      extractionStatus: 'pending',
      extractionMessage: '',
      createdAt: now,
      updatedAt: now,
    };

    await store.saveBook(book, bigBytes);
    expect(chunks.size).toBe(3); // 4MB + 4MB + 1MB

    // Delete disk file and verify restore from chunks works identically
    await fs.rm(path.join(tempDir, 'books', 'big-book-1.pdf'));
    const restoredPath = await store.getBookPdfPath('owner-test', 'big-book-1');
    expect(restoredPath).toBeTruthy();
    const restored = await fs.readFile(restoredPath!);
    expect(restored.length).toBe(bigSize);
    expect(restored[bigSize - 1]).toBe(0x42);
  });

  it('reschedules the whole book schedule, all pending assignments, and publish jobs when updated via PATCH /api/books/[id]', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-whole-schedule-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const { saveBook, saveBookPages } = await import('@/lib/server/books');
    const { replaceDraftAssignments, listBookAssignments } = await import('@/lib/server/bookAssignments');
    const { upsertBookPublishJob, listBookPublishJobs } = await import('@/lib/server/bookScheduler');
    const { PATCH: patchBookRoute } = await import('@/app/api/books/[id]/route');

    const now = Date.now();
    const book: BookRecord = {
      id: 'sched-book-1',
      userId: 'owner-test',
      title: 'Atomic Schedule',
      author: 'Tester',
      metadata: '',
      originalFilename: 'book.pdf',
      storedFilename: 'sched-book-1.pdf',
      fileSize: 8,
      startPage: 1,
      endPage: 6,
      durationDays: 3,
      startDate: '2026-12-05',
      studyMinutes: 45,
      postingTime: '08:00',
      timezone: 'Africa/Addis_Ababa',
      currentPage: 3,
      status: 'ready',
      extractionStatus: 'completed',
      extractionMessage: 'Done',
      totalPdfPages: 6,
      createdAt: now,
      updatedAt: now,
    };
    await saveBook(book, Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 52]));
    await saveBookPages(
      book,
      [1, 2, 3, 4, 5, 6].map(p => ({
        bookId: book.id,
        pdfPage: p,
        text: `# Page ${p}\n\nConcept text for page ${p} describing key principles cleanly.`,
        method: 'markdown' as const,
        confidence: null,
        warnings: [],
        requiresReview: false,
        reviewedByUser: true,
        updatedAt: now,
      }))
    );

    const initialAssignments: BookAssignmentRecord[] = [
      {
        id: 'asg-1',
        userId: 'owner-test',
        bookId: book.id,
        dayNumber: 1,
        sectionNumber: 1,
        postingTime: '08:00',
        scheduledDate: '2026-12-05',
        startPdfPage: 1,
        endPdfPage: 2,
        concepts: [{ title: 'Intro', concept: 'Intro summary', estimatedMinutes: 20 }],
        estimatedMinutes: 20,
        rationale: 'Day 1',
        status: 'completed',
        deliveryStatus: 'sent',
        updatedAt: now,
      },
      {
        id: 'asg-2',
        userId: 'owner-test',
        bookId: book.id,
        dayNumber: 2,
        sectionNumber: 1,
        postingTime: '08:00',
        scheduledDate: '2026-12-06',
        startPdfPage: 3,
        endPdfPage: 4,
        concepts: [{ title: 'Part 2', concept: 'Core chapters', estimatedMinutes: 20 }],
        estimatedMinutes: 20,
        rationale: 'Day 2',
        status: 'approved',
        deliveryStatus: 'scheduled',
        updatedAt: now,
      },
      {
        id: 'asg-3',
        userId: 'owner-test',
        bookId: book.id,
        dayNumber: 3,
        sectionNumber: 1,
        postingTime: '08:00',
        scheduledDate: '2026-12-07',
        startPdfPage: 5,
        endPdfPage: 6,
        concepts: [{ title: 'Part 3', concept: 'Closing lessons', estimatedMinutes: 20 }],
        estimatedMinutes: 20,
        rationale: 'Day 3',
        status: 'draft',
        deliveryStatus: 'pending',
        updatedAt: now,
      },
    ];
    await replaceDraftAssignments('owner-test', book.id, initialAssignments);
    await upsertBookPublishJob(book, initialAssignments[1]);

    // 1. Shift whole-book startDate, postingTime, sectionsPerDay, and timezone
    const shiftRes = await patchBookRoute(
      new Request(`http://localhost/api/books/${book.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startDate: '2026-12-20',
          durationDays: 5,
          sectionsPerDay: 2,
          postingTime: '09:15',
          postingTimes: ['09:15', '20:30'],
          timezone: 'America/New_York',
          rescheduleWholeBook: true,
        }),
      }),
      { params: Promise.resolve({ id: book.id }) }
    );
    expect(shiftRes.status).toBe(200);
    const shiftData = await shiftRes.json();
    expect(shiftData.book.startDate).toBe('2026-12-20');
    expect(shiftData.book.postingTime).toBe('09:15');
    expect(shiftData.book.timezone).toBe('America/New_York');
    expect(shiftData.rescheduledCount).toBe(2);

    const updatedList = await listBookAssignments('owner-test', book.id);
    const a1 = updatedList.find(a => a.id === 'asg-1')!;
    const a2 = updatedList.find(a => a.id === 'asg-2')!;
    const a3 = updatedList.find(a => a.id === 'asg-3')!;

    // Completed assignment remains preserved
    expect(a1.scheduledDate).toBe('2026-12-05');
    // Both remaining pending sections rescheduled together onto 2026-12-20 (2 parts/day)
    expect(a2.scheduledDate).toBe('2026-12-20');
    expect(a2.postingTime).toBe('09:15');
    expect(a2.sectionNumber).toBe(1);
    expect(a3.scheduledDate).toBe('2026-12-20');
    expect(a3.postingTime).toBe('20:30');
    expect(a3.sectionNumber).toBe(2);

    const jobs = await listBookPublishJobs('owner-test');
    const job2 = jobs.find(j => j.assignmentId === 'asg-2');
    expect(job2?.timezone).toBe('America/New_York');

    // 2. Repartition remaining pages across 2 days (1 part/day) starting 2026-12-28
    const repartitionRes = await patchBookRoute(
      new Request(`http://localhost/api/books/${book.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startDate: '2026-12-28',
          durationDays: 2,
          sectionsPerDay: 1,
          postingTime: '07:45',
          postingTimes: ['07:45'],
          repartitionRemaining: true,
          rescheduleWholeBook: true,
        }),
      }),
      { params: Promise.resolve({ id: book.id }) }
    );
    expect(repartitionRes.status).toBe(200);
    const repartData = await repartitionRes.json();
    expect(repartData.repartitioned).toBe(true);
    const nextPending = (repartData.assignments as BookAssignmentRecord[]).filter(a => a.status !== 'completed');
    expect(nextPending.length).toBeGreaterThanOrEqual(1);
    expect(nextPending[0].scheduledDate).toBe('2026-12-28');
    expect(nextPending[0].postingTime).toBe('07:45');
  });

  it('places Total Book Scheduler inside the plus disclosure section without restoring top-row Edit buttons', async () => {
    const { BookPlannerScreen } = await import('@/components/Books/BookPlannerScreen');
    const html = renderToStaticMarkup(React.createElement(BookPlannerScreen));
    expect(html).toContain('PDF, EPUB, DOCX, TXT, MD, HTML');
    expect(html).not.toContain('Edit this book');

    const tsxSource = await fs.readFile(
      path.join(process.cwd(), 'src/components/Books/BookPlannerScreen.tsx'),
      'utf8'
    );
    expect(tsxSource).toContain('Total Book Scheduler');
    expect(tsxSource).toContain('Reschedule Whole Book & Save');
    expect(tsxSource).not.toMatch(/>\s*Edit\s*<\/button>/);
  });

  it('supports chunked upload assembly and serves Ethiopic Unicode filenames safely in PDF/Markdown downloads', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-chunk-ethiopic-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const { POST: uploadChunk, DELETE: deleteUploadChunk } = await import('@/app/api/books/upload-chunk/route');
    const { POST: uploadBook } = await import('@/app/api/books/route');
    const { GET: getPdf } = await import('@/app/api/books/[id]/pdf/route');
    const { assembleStagedBookUpload, saveBookMarkdownExtraction } = await import('@/lib/server/books');
    const { GET: getMarkdown } = await import('@/app/api/books/[id]/markdown/route');

    const fullMdBytes = Buffer.from('# ሕግጋተ ስልጣን\n\nchunk one text\n\nchunk two text', 'utf8');
    const splitAt = Math.floor(fullMdBytes.length / 2);
    const uploadId = 'upload_ethiopic_12345';

    const c0Res = await uploadChunk(
      new Request(`http://localhost/api/books/upload-chunk?uploadId=${uploadId}&chunkIndex=0&totalChunks=2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(fullMdBytes.subarray(0, splitAt)),
      })
    );
    expect(c0Res.status).toBe(200);

    const c1Res = await uploadChunk(
      new Request(`http://localhost/api/books/upload-chunk?uploadId=${uploadId}&chunkIndex=1&totalChunks=2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(fullMdBytes.subarray(splitAt)),
      })
    );
    expect(c1Res.status).toBe(200);

    const finalizeRes = await uploadBook(
      new Request('http://localhost/api/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stagedUploadId: uploadId,
          totalChunks: 2,
          originalFilename: 'ሕግጋተ ስልጣን @ETHIO_PDF_BOOKS .md',
          mimeType: 'text/markdown',
          title: '',
          author: '',
          startPage: 1,
          endPage: 30,
          currentPage: 1,
          durationDays: 10,
          startDate: '2026-12-06',
          studyMinutes: 60,
          postingTime: '08:00',
          timezone: 'Africa/Addis_Ababa',
        }),
      })
    );
    expect(finalizeRes.status).toBe(201);
    const saved = (await finalizeRes.json()).book as BookRecord;
    expect(saved.title).toBe('ሕግጋተ ስልጣን @ETHIO_PDF_BOOKS');
    expect(saved.author).toBe('Unknown Author');
    expect(saved.endPage).toBe(1);

    // Staged chunks must be cleaned up automatically after finalize
    await expect(assembleStagedBookUpload('owner-test', uploadId, 2)).rejects.toThrow();

    // Non-ASCII Ethiopic Content-Disposition must never contain raw non-ASCII bytes (ERR_INVALID_CHAR)
    const pdfRes = await getPdf(
      new Request(`http://localhost/api/books/${saved.id}/pdf?inline=true`),
      { params: Promise.resolve({ id: saved.id }) }
    );
    expect(pdfRes.status).toBe(200);
    const pdfDisposition = pdfRes.headers.get('Content-Disposition') || '';
    expect(pdfDisposition).toMatch(/^[\x20-\x7E]+$/);
    expect(pdfDisposition).toContain("filename*=UTF-8''");

    await saveBookMarkdownExtraction(saved, {
      markdown: '<!-- page 1 -->\n\nሕግጋተ ስልጣን',
      bookJson: {},
      manifest: {},
      assets: [],
      pages: [],
    });
    const mdRes = await getMarkdown(
      new Request(`http://localhost/api/books/${saved.id}/markdown?download=true`),
      { params: Promise.resolve({ id: saved.id }) }
    );
    expect(mdRes.status).toBe(200);
    const mdDisposition = mdRes.headers.get('Content-Disposition') || '';
    expect(mdDisposition).toMatch(/^[\x20-\x7E]+$/);
    expect(mdDisposition).toContain("filename*=UTF-8''");

    // DELETE /api/books/upload-chunk cleans up aborted staged uploads
    const abortedUploadId = 'aborted_upload_12345';
    const abortedChunk = await uploadChunk(
      new Request(`http://localhost/api/books/upload-chunk?uploadId=${abortedUploadId}&chunkIndex=0&totalChunks=1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(Buffer.from('partial upload bytes', 'utf8')),
      })
    );
    expect(abortedChunk.status).toBe(200);

    const delRes = await deleteUploadChunk(
      new Request(`http://localhost/api/books/upload-chunk?uploadId=${abortedUploadId}`, { method: 'DELETE' })
    );
    expect(delRes.status).toBe(200);
    await expect(assembleStagedBookUpload('owner-test', abortedUploadId, 1)).rejects.toThrow();
  });

  it('configures Next.js proxyClientMaxBodySize >= 100mb so multipart book uploads >10MB are never truncated', async () => {
    const nextConfigSource = await fs.readFile(path.join(process.cwd(), 'next.config.ts'), 'utf8');
    expect(nextConfigSource).toContain("proxyClientMaxBodySize: '120mb'");
  });

  it('uploads and stores the real 50.2 MB Ethiopic scanned PDF cleanly when present on disk', async () => {
    const realPdfPath = 'C:\\Users\\yosee\\Downloads\\Telegram Desktop\\ሕግጋተ ስልጣን @ETHIO_PDF_BOOKS .pdf';
    const exists = await fs.access(realPdfPath).then(() => true, () => false);
    if (!exists) return;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-real-50mb-pdf-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const { POST: uploadChunk } = await import('@/app/api/books/upload-chunk/route');
    const { POST: uploadBook } = await import('@/app/api/books/route');
    const { GET: getPdf } = await import('@/app/api/books/[id]/pdf/route');
    const { assembleStagedBookUpload } = await import('@/lib/server/books');

    const pdfBytes = await fs.readFile(realPdfPath);
    const chunkSize = 3 * 1024 * 1024;
    const totalChunks = Math.ceil(pdfBytes.length / chunkSize);
    const uploadId = 'real_ethiopic_50mb_01';

    for (let idx = 0; idx < totalChunks; idx += 1) {
      const start = idx * chunkSize;
      const end = Math.min(pdfBytes.length, start + chunkSize);
      const chunkRes = await uploadChunk(
        new Request(`http://localhost/api/books/upload-chunk?uploadId=${uploadId}&chunkIndex=${idx}&totalChunks=${totalChunks}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(pdfBytes.subarray(start, end)),
        })
      );
      expect(chunkRes.status).toBe(200);
    }

    const finalizeRes = await uploadBook(
      new Request('http://localhost/api/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stagedUploadId: uploadId,
          totalChunks,
          originalFilename: 'ሕግጋተ ስልጣን @ETHIO_PDF_BOOKS .pdf',
          mimeType: 'application/pdf',
          title: '',
          author: '',
          startPage: 1,
          endPage: 30,
          currentPage: 1,
          durationDays: 30,
          startDate: '2026-12-06',
          studyMinutes: 60,
          postingTime: '08:00',
          timezone: 'Africa/Addis_Ababa',
        }),
      })
    );
    expect(finalizeRes.status).toBe(201);
    const saved = (await finalizeRes.json()).book as BookRecord;
    expect(saved.title).toBe('ሕግጋተ ስልጣን @ETHIO_PDF_BOOKS');
    expect(saved.author).toBe('Unknown Author');
    expect(saved.fileSize).toBe(pdfBytes.length);
    if (saved.totalPdfPages) {
      expect(saved.totalPdfPages).toBe(333);
    }

    await expect(assembleStagedBookUpload('owner-test', uploadId, totalChunks)).rejects.toThrow();

    const pdfRes = await getPdf(
      new Request(`http://localhost/api/books/${saved.id}/pdf?inline=true`),
      { params: Promise.resolve({ id: saved.id }) }
    );
    expect(pdfRes.status).toBe(200);
    const disp = pdfRes.headers.get('Content-Disposition') || '';
    expect(disp).toMatch(/^[\x20-\x7E]+$/);
    expect(disp).toContain("filename*=UTF-8''");
  }, 30_000);

  it('restores 52+ MB book_file_chunks and staged_book_uploads from Neon without hitting the 64 MiB HTTP 507 response cap', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'samsspace-neon-64mb-guard-'));
    prevBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = tempDir;
    vi.resetModules();

    const bookChunks = new Map<string, string>();
    const stagedChunks = new Map<string, string>();
    const booksMap = new Map<string, BookRecord>();
    const NEON_MAX_HTTP_BYTES = 67_108_864;
    let sliceFallbackUsed = false;

    const fakeSql = Object.assign(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join('?');
      let result: unknown[] = [];

      if (q.includes('INSERT INTO books')) {
        booksMap.set(String(values[0]), JSON.parse(String(values[2])));
      } else if (q.includes('SELECT data FROM books WHERE id =')) {
        const b = booksMap.get(String(values[0]));
        result = b ? [{ data: b }] : [];
      } else if (q.includes('DELETE FROM book_file_chunks')) {
        for (const k of bookChunks.keys()) {
          if (k.startsWith(`${String(values[0])}:`)) bookChunks.delete(k);
        }
      } else if (q.includes('INSERT INTO book_file_chunks')) {
        bookChunks.set(`${String(values[0])}:${String(values[1])}`, String(values[2]));
      } else if (q.includes('FROM book_file_chunks')) {
        if (q.includes('length(data)')) {
          const idx = Number(values[1]);
          const b64 = bookChunks.get(`${String(values[0])}:${idx}`);
          result = b64 ? [{ byte_len: Buffer.from(b64, 'base64').length }] : [];
        } else if (q.includes('substr(data')) {
          sliceFallbackUsed = true;
          const offsetZeroBased = Number(values[0]) - 1;
          const sliceLen = Number(values[1]);
          const bookId = String(values[2]);
          const idx = Number(values[3]);
          const b64 = bookChunks.get(`${bookId}:${idx}`);
          if (b64) {
            const raw = Buffer.from(b64, 'base64');
            result = [{ data_base64: raw.subarray(offsetZeroBased, offsetZeroBased + sliceLen).toString('base64') }];
          }
        } else if (q.includes('AND chunk_index =')) {
          const idx = Number(values[1]);
          // Simulate a dropped Neon TLS socket on chunk 0 so the 512 KB substr fallback is exercised
          if (idx === 0) {
            throw new Error('TypeError: terminated (UND_ERR_SOCKET)');
          }
          const b64 = bookChunks.get(`${String(values[0])}:${idx}`);
          result = b64 ? [{ chunk_index: idx, data_base64: b64 }] : [];
        } else {
          const prefix = `${String(values[0])}:`;
          result = Array.from(bookChunks.entries())
            .filter(([k]) => k.startsWith(prefix))
            .map(([k, b64]) =>
              q.includes('encode(data')
                ? { chunk_index: Number(k.split(':')[1]), data_base64: b64 }
                : { chunk_index: Number(k.split(':')[1]) }
            )
            .sort((a, b) => a.chunk_index - b.chunk_index);
        }
      } else if (q.includes('INSERT INTO staged_book_uploads')) {
        stagedChunks.set(`${String(values[0])}:${String(values[1])}:${String(values[2])}`, String(values[3]));
      } else if (q.includes('DELETE FROM staged_book_uploads')) {
        for (const k of stagedChunks.keys()) {
          if (k.startsWith(`${String(values[0])}:${String(values[1])}:`)) stagedChunks.delete(k);
        }
      } else if (q.includes('FROM staged_book_uploads')) {
        const prefix = `${String(values[0])}:${String(values[1])}:`;
        if (q.includes('AND chunk_index =')) {
          const idx = Number(values[2]);
          const b64 = stagedChunks.get(`${prefix}${idx}`);
          result = b64 ? [{ chunk_index: idx, data_base64: b64 }] : [];
        } else {
          result = Array.from(stagedChunks.entries())
            .filter(([k]) => k.startsWith(prefix))
            .map(([k, b64]) =>
              q.includes('encode(data')
                ? { chunk_index: Number(k.split(':')[2]), data_base64: b64 }
                : { chunk_index: Number(k.split(':')[2]) }
            )
            .sort((a, b) => a.chunk_index - b.chunk_index);
        }
      }

      if (JSON.stringify(result).length > NEON_MAX_HTTP_BYTES) {
        throw new Error('NeonDbError: Server error (HTTP status 507): {"message":"response is too large (max is 67108864 bytes)"}');
      }
      return result;
    }, {});

    activeMockDb = fakeSql;
    const store = await import('@/lib/server/books');

    // 1. Test 52 MB book_file_chunks restoration (~71 MB base64 total > 64 MiB Neon limit)
    const size52Mb = 52 * 1024 * 1024;
    const bigBytes = new Uint8Array(size52Mb);
    bigBytes.set(Buffer.from('%PDF-1.7\n', 'ascii'), 0);
    bigBytes[size52Mb - 1] = 0x5a;

    const now = Date.now();
    await store.saveBook(
      {
        id: 'book-52mb-guard',
        userId: 'owner-test',
        title: '52MB Book',
        author: 'Author',
        metadata: '',
        originalFilename: '52mb.pdf',
        storedFilename: 'book-52mb-guard.pdf',
        fileSize: size52Mb,
        startPage: 1,
        endPage: 333,
        durationDays: 30,
        startDate: '2026-12-06',
        studyMinutes: 60,
        postingTime: '08:00',
        timezone: 'Africa/Addis_Ababa',
        currentPage: 1,
        status: 'draft',
        extractionStatus: 'pending',
        extractionMessage: '',
        createdAt: now,
        updatedAt: now,
      },
      bigBytes
    );
    expect(bookChunks.size).toBe(13);

    await fs.rm(path.join(tempDir, 'books', 'book-52mb-guard.pdf'));
    const restoredPath = await store.getBookPdfPath('owner-test', 'book-52mb-guard');
    expect(restoredPath).toBeTruthy();
    expect(sliceFallbackUsed).toBe(true);
    const restored = await fs.readFile(restoredPath!);
    expect(restored.length).toBe(size52Mb);
    expect(restored.subarray(0, 8).toString('ascii')).toBe('%PDF-1.7');
    expect(restored[size52Mb - 1]).toBe(0x5a);

    // 2. Test 51 MB staged_book_uploads cross-container DB reassembly (~69 MB base64 > 64 MiB limit)
    const stagedUploadId = 'staged_51mb_cross_container';
    const chunkSize = 3 * 1024 * 1024;
    const totalStagedChunks = 17;
    for (let idx = 0; idx < totalStagedChunks; idx += 1) {
      const part = new Uint8Array(chunkSize);
      part[0] = idx + 1;
      part[chunkSize - 1] = (idx + 7) & 0xff;
      await store.saveStagedBookChunk('owner-test', stagedUploadId, idx, part);
    }
    await fs.rm(path.join(tempDir, 'books', '_staging'), { recursive: true, force: true });
    const assembled = await store.assembleStagedBookUpload('owner-test', stagedUploadId, totalStagedChunks);
    expect(assembled.length).toBe(totalStagedChunks * chunkSize);
    expect(assembled[0]).toBe(1);
    expect(assembled[assembled.length - 1]).toBe((16 + 7) & 0xff);
  }, 30_000);
});
