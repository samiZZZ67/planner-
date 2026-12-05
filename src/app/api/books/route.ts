import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import {
  assembleStagedBookUpload,
  cleanupStagedBookUpload,
  getBookPdfPath,
  listBooks,
  listBookTombstones,
  saveBook,
  updateBook,
} from '@/lib/server/books';
import { detectBookFileFormat } from '@/lib/books/bookFileFormats';
import { countPdfPages } from '@/lib/server/books/markdownExtractor';
import type { BookRecord } from '@/lib/books/types';

const MAX_PDF_BYTES = 100 * 1024 * 1024;

function fallbackTitleFromFilename(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim();
  return withoutExt.slice(0, 240);
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to access your book planner.' }, { status: 401 });
  const url = new URL(request.url);
  const sinceParam = Number(url.searchParams.get('since') || '0');
  const since = Number.isFinite(sinceParam) && sinceParam > 0 ? sinceParam : 0;
  const [books, tombstones] = await Promise.all([
    listBooks(session.userId),
    listBookTombstones(session.userId, since),
  ]);
  return NextResponse.json({
    books,
    deletedBookIds: tombstones.map(t => t.id),
    tombstones,
  });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to upload a book.' }, { status: 401 });

  let stagedUploadId = '';
  try {
    const contentType = request.headers.get('content-type') || '';
    let file: File | null = null;
    let totalChunks = 0;
    let originalFilename = '';
    let mimeType = '';
    let rawTitle = '';
    let rawAuthor = '';
    let parsedStartPage = 1;
    let parsedEndPage = 30;
    let durationDays = 30;
    let parsedCurrentPage = 1;
    let startDate = new Date().toISOString().slice(0, 10);
    let studyMinutes = 60;
    let postingTime = '08:00';
    let timezone = 'Africa/Addis_Ababa';
    let metadata = '';

    if (contentType.includes('application/json')) {
      const body = await request.json();
      stagedUploadId = String(body?.stagedUploadId || '').trim();
      totalChunks = Number(body?.totalChunks);
      originalFilename = String(body?.originalFilename || '').trim();
      mimeType = String(body?.mimeType || '').trim();
      rawTitle = String(body?.title || '').trim();
      rawAuthor = String(body?.author || '').trim();
      parsedStartPage = Number(body?.startPage);
      parsedEndPage = Number(body?.endPage);
      durationDays = Number(body?.durationDays);
      parsedCurrentPage = Number(body?.currentPage);
      startDate = String(body?.startDate || startDate);
      studyMinutes = Number(body?.studyMinutes || 60);
      postingTime = String(body?.postingTime || '08:00');
      timezone = String(body?.timezone || 'Africa/Addis_Ababa');
      metadata = String(body?.metadata || '').trim().slice(0, 2000);
    } else {
      const form = await request.formData();
      const maybeFile = form.get('pdf');
      file = maybeFile instanceof File ? maybeFile : null;
      stagedUploadId = String(form.get('stagedUploadId') || '').trim();
      totalChunks = Number(form.get('totalChunks'));
      originalFilename = String(file?.name || form.get('originalFilename') || '').trim();
      mimeType = String(file?.type || form.get('mimeType') || '').trim();
      rawTitle = String(form.get('title') || '').trim();
      rawAuthor = String(form.get('author') || '').trim();
      parsedStartPage = Number(form.get('startPage'));
      parsedEndPage = Number(form.get('endPage'));
      durationDays = Number(form.get('durationDays'));
      parsedCurrentPage = Number(form.get('currentPage'));
      startDate = String(form.get('startDate') || startDate);
      studyMinutes = Number(form.get('studyMinutes') || 60);
      postingTime = String(form.get('postingTime') || '08:00');
      timezone = String(form.get('timezone') || 'Africa/Addis_Ababa');
      metadata = String(form.get('metadata') || '').trim().slice(0, 2000);
    }

    const title = rawTitle || fallbackTitleFromFilename(originalFilename);
    const author = rawAuthor || 'Unknown Author';

    let bytes: Uint8Array;
    if (stagedUploadId) {
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(stagedUploadId) || !Number.isInteger(totalChunks) || totalChunks < 1) {
        return NextResponse.json({ error: 'Invalid chunked upload payload.' }, { status: 400 });
      }
      bytes = await assembleStagedBookUpload(session.userId, stagedUploadId, totalChunks);
      if (bytes.length < 5 || bytes.length > MAX_PDF_BYTES) {
        return NextResponse.json({ error: 'Choose a book file smaller than 100 MB.' }, { status: 400 });
      }
    } else {
      if (!file || file.size < 5 || file.size > MAX_PDF_BYTES) {
        return NextResponse.json({ error: 'Choose a book file smaller than 100 MB.' }, { status: 400 });
      }
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        return NextResponse.json({ error: 'The uploaded file could not be read.' }, { status: 400 });
      }
    }

    if (!title || !Number.isInteger(parsedStartPage) || !Number.isInteger(parsedEndPage) || parsedStartPage < 1 || parsedEndPage < parsedStartPage || !Number.isInteger(parsedCurrentPage) || parsedCurrentPage < parsedStartPage || parsedCurrentPage > parsedEndPage || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 1095 || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T12:00:00Z`)) || !Number.isInteger(studyMinutes) || studyMinutes < 5 || studyMinutes > 1440) {
      return NextResponse.json({ error: 'Enter a title, valid page range, and duration between 1 and 1095 days.' }, { status: 400 });
    }
    if (!/^\d{2}:\d{2}$/.test(postingTime) || !Number.isFinite(Date.parse(`1970-01-01T${postingTime}:00Z`))) {
      return NextResponse.json({ error: 'Enter a valid posting time.' }, { status: 400 });
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      return NextResponse.json({ error: 'Enter a valid IANA timezone.' }, { status: 400 });
    }

    const detected = detectBookFileFormat(originalFilename, mimeType, bytes);
    if (!detected.ok) {
      return NextResponse.json({ error: detected.error }, { status: 400 });
    }

    const id = randomUUID();
    const now = Date.now();
    let startPage = parsedStartPage;
    let endPage = parsedEndPage;
    let currentPage = parsedCurrentPage;

    const initialRecord: BookRecord = {
      id, userId: session.userId, title, author, metadata,
      originalFilename: originalFilename.slice(0, 255) || `${title}.${detected.ext}`,
      storedFilename: `${id}.${detected.ext}`,
      fileSize: detected.normalizedBytes.length,
      startPage, endPage, durationDays, startDate, studyMinutes, postingTime, timezone, currentPage,
      status: 'draft', extractionStatus: 'pending',
      extractionMessage: `${detected.format.toUpperCase()} saved privately. Ready for Markdown extraction.`,
      autoPublish: true,
      automationStatus: 'queued',
      createdAt: now, updatedAt: now,
    };
    await saveBook(initialRecord, detected.normalizedBytes);

    // Best-effort total page probe so short documents (< default 30 pages) clamp cleanly on upload
    let finalRecord = initialRecord;
    try {
      const diskPath = await getBookPdfPath(session.userId, id);
      if (diskPath) {
        const totalPdfPages = await countPdfPages(diskPath);
        if (Number.isInteger(totalPdfPages) && totalPdfPages >= 1) {
          startPage = Math.max(1, Math.min(startPage, totalPdfPages));
          endPage = Math.max(startPage, Math.min(endPage, totalPdfPages));
          currentPage = Math.max(startPage, Math.min(currentPage, endPage));
          finalRecord = await updateBook({
            ...initialRecord,
            startPage,
            endPage,
            currentPage,
            totalPdfPages,
          });
        }
      }
    } catch {
      // Page count will still clamp cleanly during extraction
    }

    return NextResponse.json({ book: finalRecord }, { status: 201 });
  } catch (error) {
    console.error('[Books API] Could not save PDF or book record:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The book file could not be stored on this server.' }, { status: 500 });
  } finally {
    if (stagedUploadId) {
      try {
        await cleanupStagedBookUpload(session.userId, stagedUploadId);
      } catch {
        // Ignore non-fatal cleanup errors on upload finalization
      }
    }
  }
}
