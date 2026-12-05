import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getBookPdfPath, listBooks, listBookTombstones, saveBook, updateBook } from '@/lib/server/books';
import { detectBookFileFormat } from '@/lib/books/bookFileFormats';
import { countPdfPages } from '@/lib/server/books/markdownExtractor';
import type { BookRecord } from '@/lib/books/types';

const MAX_PDF_BYTES = 100 * 1024 * 1024;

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

  try {
    const form = await request.formData();
    const file = form.get('pdf');
    const title = String(form.get('title') || '').trim();
    const author = String(form.get('author') || '').trim();
    const parsedStartPage = Number(form.get('startPage'));
    const parsedEndPage = Number(form.get('endPage'));
    const durationDays = Number(form.get('durationDays'));
    const parsedCurrentPage = Number(form.get('currentPage'));
    const startDate = String(form.get('startDate') || new Date().toISOString().slice(0, 10));
    const studyMinutes = Number(form.get('studyMinutes') || 60);
    const postingTime = String(form.get('postingTime') || '08:00');
    const timezone = String(form.get('timezone') || 'Africa/Addis_Ababa');
    const metadata = String(form.get('metadata') || '').trim().slice(0, 2000);

    if (!(file instanceof File) || file.size < 5 || file.size > MAX_PDF_BYTES) {
      return NextResponse.json({ error: 'Choose a book file smaller than 100 MB.' }, { status: 400 });
    }
    if (!title || !author || !Number.isInteger(parsedStartPage) || !Number.isInteger(parsedEndPage) || parsedStartPage < 1 || parsedEndPage < parsedStartPage || !Number.isInteger(parsedCurrentPage) || parsedCurrentPage < parsedStartPage || parsedCurrentPage > parsedEndPage || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 1095 || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T12:00:00Z`)) || !Number.isInteger(studyMinutes) || studyMinutes < 5 || studyMinutes > 1440) {
      return NextResponse.json({ error: 'Enter a title, author, valid page range, and duration between 1 and 1095 days.' }, { status: 400 });
    }
    if (!/^\d{2}:\d{2}$/.test(postingTime) || !Number.isFinite(Date.parse(`1970-01-01T${postingTime}:00Z`))) {
      return NextResponse.json({ error: 'Enter a valid posting time.' }, { status: 400 });
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      return NextResponse.json({ error: 'Enter a valid IANA timezone.' }, { status: 400 });
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return NextResponse.json({ error: 'The uploaded file could not be read.' }, { status: 400 });
    }
    const detected = detectBookFileFormat(file.name, file.type, bytes);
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
      originalFilename: file.name.slice(0, 255), storedFilename: `${id}.${detected.ext}`, fileSize: detected.normalizedBytes.length,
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
    return NextResponse.json({ error: 'The PDF could not be stored on this server.' }, { status: 500 });
  }
}
