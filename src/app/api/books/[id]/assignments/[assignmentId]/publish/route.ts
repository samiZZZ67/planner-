import type { RouteContext } from '@/types';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getBook, listBookPages, updateBook } from '@/lib/server/books';
import { listBookAssignments, updateBookAssignment } from '@/lib/server/bookAssignments';
import { deliverLessonToChannel, redactBotToken, TelegramClientError } from '@/lib/server/telegram';
import {
  computeScheduledDeliveryTimestamp,
  deriveCanonicalDeliveryState,
  markLessonFailed,
} from '@/lib/server/telegram/deliveryQueue';
import { orderCompleteAssignmentPages } from '@/lib/server/books/sourceCoverage';
import { getZonedDateString } from '@/lib/date/bookDeliverySchedule';
import { normalizeTimeString } from '@/lib/date/ethiopianTime';
import type { BookAssignmentRecord, BookRecord } from '@/lib/books/types';

function addScheduleDays(date: string, days: number) {
  const shifted = new Date(`${date}T12:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

async function continueDailyScheduleAfterOverride(userId: string, book: BookRecord) {
  const assignments = await listBookAssignments(userId, book.id);
  const assignmentsByDay = new Map<number, BookAssignmentRecord[]>();

  for (const assignment of assignments) {
    const day = assignmentsByDay.get(assignment.dayNumber) || [];
    day.push(assignment);
    assignmentsByDay.set(assignment.dayNumber, day);
  }

  const pendingDays = [...assignmentsByDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, dayAssignments]) =>
      dayAssignments.filter(
        assignment =>
          assignment.status !== 'completed' &&
          assignment.status !== 'superseded' &&
          assignment.deliveryStatus !== 'cancelled' &&
          deriveCanonicalDeliveryState(assignment) !== 'delivered',
      ),
    )
    .filter(dayAssignments => dayAssignments.length > 0);

  let scheduledDate = addScheduleDays(getZonedDateString(Date.now(), book.timezone), 1);
  for (const dayAssignments of pendingDays) {
    for (const assignment of dayAssignments) {
      if (assignment.scheduledDate === scheduledDate) continue;

      const postingTime = normalizeTimeString(assignment.postingTime || book.postingTime || '08:00');
      const nextScheduledAt = computeScheduledDeliveryTimestamp(
        { ...assignment, scheduledDate, postingTime },
        book,
      );
      await updateBookAssignment({
        ...assignment,
        scheduledDate,
        postingTime,
        scheduledDeliveryAt: nextScheduledAt,
        updatedAt: Date.now(),
      });
    }

    scheduledDate = addScheduleDays(scheduledDate, 1);
  }
}

async function advanceCourseIfDayComplete(
  userId: string,
  book: BookRecord,
  delivered: BookAssignmentRecord,
): Promise<BookRecord> {
  const refreshed = await listBookAssignments(userId, book.id);
  const sameDay = refreshed.filter(
    item => item.dayNumber === delivered.dayNumber && item.status !== 'superseded',
  );
  const allComplete = sameDay.every(
    item =>
      item.id === delivered.id ||
      item.status === 'completed' ||
      deriveCanonicalDeliveryState(item) === 'delivered',
  );
  if (!allComplete) return book;

  const maxDayEndPage = Math.max(delivered.endPdfPage, ...sameDay.map(item => item.endPdfPage));
  const nextCurrentPage = Math.min(book.endPage + 1, Math.max(book.currentPage, maxDayEndPage + 1));
  return updateBook({
    ...book,
    currentPage: nextCurrentPage,
    status: nextCurrentPage > book.endPage ? 'ready' : book.status,
  });
}

export async function POST(
  request: Request,
  context: RouteContext<'/api/books/[id]/assignments/[assignmentId]/publish'>,
) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to publish a reading assignment.' }, { status: 401 });
  const { id, assignmentId } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
  const assignments = await listBookAssignments(session.userId, id);
  const assignment = assignments.find(item => item.id === assignmentId);
  if (!assignment) return NextResponse.json({ error: 'Reading assignment not found.' }, { status: 404 });

  const url = new URL(request.url);
  const body = (await request.json().catch(() => ({}))) as {
    sendNow?: boolean;
    override?: boolean;
    forceRetryBlockedDelivery?: boolean;
  };
  const isSendNow = Boolean(body?.sendNow || body?.override || url.searchParams.get('sendNow') === 'true');
  const forceRetryBlockedDelivery = body?.forceRetryBlockedDelivery === true;

  if (!isSendNow && (assignment.status !== 'approved' || !assignment.studyNotes)) {
    return NextResponse.json({ error: 'Approve this assignment and its study notes before publishing.' }, { status: 409 });
  }

  try {
    const pages = orderCompleteAssignmentPages(
      assignment,
      await listBookPages(session.userId, id, assignment.startPdfPage, assignment.endPdfPage),
    );
    const previous = assignments.find(item => item.dayNumber === assignment.dayNumber - 1);

    if (!process.env.VITEST) {
      try {
        const { getOrGenerateLearningPackage } = await import('@/lib/server/books/learningContent');
        const pkg = await getOrGenerateLearningPackage(session.userId, book, assignment, pages);
        assignment.learningPackage = pkg;
      } catch (lpErr: unknown) {
        const lpMsg = lpErr instanceof Error ? lpErr.message : String(lpErr);
        console.warn('[Publish] Auto learning package generation warning:', lpMsg);
      }
    }

    const triggerType =
      isSendNow || assignment.status === 'completed' || deriveCanonicalDeliveryState(assignment) === 'delivered'
        ? 'manual_resend'
        : 'manual_send';

    const result = await deliverLessonToChannel({
      userId: session.userId,
      book,
      assignment,
      pages,
      previousAssignment: previous,
      triggerType,
      requireApproved: !isSendNow,
      forceRetryBlockedDelivery,
      forceResendCompleted: triggerType === 'manual_resend',
    });

    const isEntirelyBlank = pages.every(p => !p.text?.trim() || p.method === 'empty');
    let updatedBook = await advanceCourseIfDayComplete(session.userId, book, assignment);

    if (isEntirelyBlank) {
      const allAssignments = await listBookAssignments(session.userId, id);
      const nextAssignment = allAssignments.find(item => item.dayNumber === assignment.dayNumber + 1);
      if (nextAssignment && nextAssignment.status !== 'completed' && !nextAssignment.deliveryUncertain) {
        const nextPages = await listBookPages(session.userId, id, nextAssignment.startPdfPage, nextAssignment.endPdfPage);
        if (nextPages.length > 0) {
          try {
            console.log(`[Publish] Auto-advancing from blank section Day ${assignment.dayNumber} to Day ${nextAssignment.dayNumber}...`);
            await deliverLessonToChannel({
              userId: session.userId,
              book: updatedBook,
              assignment: nextAssignment,
              pages: nextPages,
              previousAssignment: assignment,
              triggerType: 'manual_send',
            });
            updatedBook = await advanceCourseIfDayComplete(session.userId, updatedBook, nextAssignment);
          } catch (nextErr: unknown) {
            const nextMsg = nextErr instanceof Error ? nextErr.message : String(nextErr);
            console.warn('[Publish] Auto-advance next assignment dispatch warning:', nextMsg);
          }
        }
      }
    }

    let scheduleWarning: string | undefined;
    if (isSendNow) {
      try {
        await continueDailyScheduleAfterOverride(session.userId, updatedBook);
      } catch (scheduleError) {
        scheduleWarning =
          scheduleError instanceof Error ? scheduleError.message : 'Could not advance the remaining daily schedule.';
        console.error('[Publish] Could not continue daily schedule after manual override:', scheduleWarning);
      }
    }

    const updatedAssignment =
      (await listBookAssignments(session.userId, id)).find(item => item.id === assignmentId) || assignment;

    return NextResponse.json({
      ok: true,
      delivery: result.delivery,
      channel: result.channel,
      bot: result.bot,
      book: updatedBook,
      assignment: updatedAssignment,
      quizSession: null,
      scheduleWarning,
    });
  } catch (error) {
    const failure = error as Error & { delivery?: unknown };
    const safeMsg = redactBotToken(failure.message);
    if (/source is incomplete|unassigned PDF pages|another book|OCR review/i.test(safeMsg)) {
      return NextResponse.json({ error: safeMsg }, { status: 409 });
    }

    // Ensure non-Telegram errors (e.g., source coverage before deliverLessonToChannel) don't leave stale state
    const currentList = await listBookAssignments(session.userId, id).catch(() => []);
    const persisted = currentList.find(item => item.id === assignmentId);
    if (persisted && deriveCanonicalDeliveryState(persisted) === 'sending') {
      const isPermanent = error instanceof TelegramClientError && error.isPermanent;
      const isUncertain = error instanceof TelegramClientError && error.isUncertain;
      await markLessonFailed(
        assignmentId,
        { errorMessage: safeMsg, isPermanent, isUncertain },
        Date.now(),
      ).catch(() => undefined);
    }

    return NextResponse.json(
      { error: safeMsg, delivery: failure.delivery },
      { status: /already exists|currently|already sending/i.test(safeMsg) ? 409 : 502 },
    );
  }
}
