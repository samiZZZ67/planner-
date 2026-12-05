import type { RouteContext } from '@/types';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { deleteBook, getBook, getBookTombstone, isBookDeleted, updateBook } from '@/lib/server/books';
import { deleteBookAssignments } from '@/lib/server/bookAssignments';
import { deleteBookPublishJobs } from '@/lib/server/bookScheduler';
import { deleteBookDeliveries } from '@/lib/server/telegram';
import { rescheduleWholeBookAssignments } from '@/lib/server/books/wholeBookScheduler';
import { normalizeTimeString } from '@/lib/date/ethiopianTime';
import { defaultPostingTimes } from '@/lib/books/types';

export async function PATCH(request: Request, context: RouteContext<'/api/books/[id]'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to update this book.' }, { status: 401 });
  const { id } = await context.params;
  if (await isBookDeleted(session.userId, id)) {
    return NextResponse.json({ error: 'Book was deleted.' }, { status: 404 });
  }
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
  try {
    const body = await request.json();
    const title = typeof body.title === 'string' ? body.title.trim() : book.title;
    const author = typeof body.author === 'string' ? body.author.trim() : book.author;
    const metadata = typeof body.metadata === 'string' ? body.metadata.trim().slice(0, 2000) : book.metadata;
    const rawPostingTime = typeof body.postingTime === 'string' ? normalizeTimeString(body.postingTime) : book.postingTime;
    const postingTime = rawPostingTime || book.postingTime;
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : book.timezone;
    const startDate = typeof body.startDate === 'string' ? body.startDate.trim() : book.startDate;
    const startPage = body.startPage === undefined ? book.startPage : Number(body.startPage);
    const endPage = body.endPage === undefined ? book.endPage : Number(body.endPage);
    const durationDays = body.durationDays === undefined ? book.durationDays : Number(body.durationDays);
    const studyMinutes = body.studyMinutes === undefined ? book.studyMinutes : Number(body.studyMinutes);
    const currentPageRaw = body.currentPage === undefined ? book.currentPage : Number(body.currentPage);
    const maxAllowedPage = book.totalPdfPages ? Math.max(book.endPage, book.totalPdfPages) : Math.max(book.endPage, endPage);

    if (
      !Number.isInteger(startPage) ||
      !Number.isInteger(endPage) ||
      startPage < 1 ||
      endPage < startPage ||
      endPage > maxAllowedPage
    ) {
      return NextResponse.json(
        { error: `Page range must be between 1 and ${maxAllowedPage}.` },
        { status: 400 }
      );
    }

    const currentPage = Math.max(startPage, Math.min(endPage + 1, currentPageRaw));

    const rawSectionsPerDay = body.sectionsPerDay === undefined ? (book.sectionsPerDay || 1) : Number(body.sectionsPerDay);
    if (
      !title ||
      title.length > 240 ||
      !author ||
      author.length > 240 ||
      !Number.isInteger(durationDays) ||
      durationDays < 1 ||
      durationDays > 1095 ||
      !Number.isInteger(studyMinutes) ||
      studyMinutes < 5 ||
      studyMinutes > 1440 ||
      !Number.isInteger(currentPage) ||
      !Number.isInteger(rawSectionsPerDay) ||
      rawSectionsPerDay < 1 ||
      rawSectionsPerDay > 6
    ) {
      return NextResponse.json({ error: 'Check the title, author, reading days, parts per day, study minutes, and current page.' }, { status: 400 });
    }
    if (!/^\d{2}:\d{2}$/.test(postingTime) || !Number.isFinite(Date.parse(`1970-01-01T${postingTime}:00Z`)) || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T12:00:00Z`))) {
      return NextResponse.json({ error: 'Enter a valid start date and posting time.' }, { status: 400 });
    }
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch {
      return NextResponse.json({ error: 'Enter a valid IANA timezone.' }, { status: 400 });
    }

    const rawTimes = Array.isArray(body.postingTimes) ? body.postingTimes : book.postingTimes;
    const fallbackTimes = defaultPostingTimes(rawSectionsPerDay, postingTime);
    const normalizedTimes = Array.from({ length: rawSectionsPerDay }, (_, idx) => {
      const candidate = normalizeTimeString(String(rawTimes?.[idx] || ''));
      if (/^\d{2}:\d{2}$/.test(candidate)) return candidate;
      return idx === 0 ? postingTime : (fallbackTimes[idx] || postingTime);
    });

    const autoPublish = typeof body.autoPublish === 'boolean' ? body.autoPublish : book.autoPublish;

    const updated = await updateBook({
      ...book,
      title,
      author,
      metadata,
      startPage,
      endPage,
      postingTime: normalizedTimes[0] || postingTime,
      postingTimes: normalizedTimes,
      sectionsPerDay: rawSectionsPerDay,
      timezone,
      startDate,
      durationDays,
      studyMinutes,
      currentPage,
      autoPublish,
    });

    const scheduleChanged =
      Boolean(body.rescheduleWholeBook) ||
      Boolean(body.repartitionRemaining) ||
      startDate !== book.startDate ||
      (normalizedTimes[0] || postingTime) !== book.postingTime ||
      timezone !== book.timezone ||
      durationDays !== book.durationDays ||
      rawSectionsPerDay !== (book.sectionsPerDay || 1) ||
      startPage !== book.startPage ||
      endPage !== book.endPage ||
      JSON.stringify(normalizedTimes) !== JSON.stringify(book.postingTimes || []);

    if (scheduleChanged) {
      const rescheduled = await rescheduleWholeBookAssignments({
        userId: session.userId,
        updatedBook: updated,
        repartitionRemaining: Boolean(body.repartitionRemaining),
        preferredProvider: typeof body.preferredProvider === 'string' ? body.preferredProvider : undefined,
      });
      return NextResponse.json({
        book: updated,
        assignments: rescheduled.assignments,
        rescheduledCount: rescheduled.rescheduledCount,
        repartitioned: rescheduled.repartitioned,
      });
    }

    return NextResponse.json({ book: updated });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not update this book.' }, { status: 400 });
  }
}

export async function DELETE(request: Request, context: RouteContext<'/api/books/[id]'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to delete this book.' }, { status: 401 });
  const { id } = await context.params;
  try {
    const existingTombstone = await getBookTombstone(session.userId, id);
    const book = await getBook(session.userId, id);
    if (!book && existingTombstone) {
      return NextResponse.json({ ok: true, id, deletedAt: existingTombstone.deletedAt, alreadyDeleted: true });
    }
    if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
    await Promise.all([
      deleteBookAssignments(session.userId, id),
      deleteBookPublishJobs(session.userId, id),
      deleteBookDeliveries(session.userId, id),
    ]);
    await deleteBook(session.userId, id);
    const tombstone = await getBookTombstone(session.userId, id);
    return NextResponse.json({ ok: true, id, deletedAt: tombstone?.deletedAt ?? Date.now() });
  } catch {
    return NextResponse.json({ error: 'Could not delete this book and its saved reading data.' }, { status: 500 });
  }
}
