import { listBookPages } from '../books';
import {
  listBookAssignments,
  replacePendingAssignments,
  updateBookAssignment,
} from '../bookAssignments';
import {
  cancelBookPublishJob,
  rescheduleBookPublishJob,
  upsertBookPublishJob,
} from '../bookScheduler';
import { generateConceptReadingPlan } from '../readingPlan';
import { getDeliveryZonedTimestamp } from '@/lib/date/bookDeliverySchedule';
import { normalizeTimeString } from '@/lib/date/ethiopianTime';
import {
  defaultPostingTimes,
  type BookAssignmentRecord,
  type BookRecord,
} from '@/lib/books/types';

export function addCalendarDays(dateStr: string, offsetDays: number): string {
  const safeBase = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? dateStr
    : new Date().toISOString().slice(0, 10);
  const dt = new Date(`${safeBase}T12:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
}

export function normalizeBookPostingSchedule(book: BookRecord): {
  sectionsPerDay: number;
  postingTime: string;
  postingTimes: string[];
} {
  const sectionsPerDay = Math.max(1, Math.min(6, Math.floor(book.sectionsPerDay || 1)));
  const primaryTime = normalizeTimeString(book.postingTime || '08:00');
  const fallback = defaultPostingTimes(sectionsPerDay, primaryTime);
  const provided = Array.isArray(book.postingTimes)
    ? book.postingTimes.map(t => normalizeTimeString(String(t || primaryTime))).filter(t => /^\d{2}:\d{2}$/.test(t))
    : [];
  const postingTimes = Array.from({ length: sectionsPerDay }, (_, idx) => provided[idx] || fallback[idx] || primaryTime);
  return {
    sectionsPerDay,
    postingTime: postingTimes[0] || primaryTime,
    postingTimes,
  };
}

export interface WholeBookRescheduleResult {
  assignments: BookAssignmentRecord[];
  rescheduledCount: number;
  repartitioned: boolean;
}

/**
 * Reschedule the entire remaining book reading plan (start date, total reading days,
 * parts per day, daily posting times, and timezone), keeping already completed/delivered
 * sections untouched and updating every pending assignment and scheduled publish job.
 */
export async function rescheduleWholeBookAssignments(params: {
  userId: string;
  updatedBook: BookRecord;
  repartitionRemaining?: boolean;
  preferredProvider?: string;
}): Promise<WholeBookRescheduleResult> {
  const { userId, updatedBook } = params;
  const existing = await listBookAssignments(userId, updatedBook.id);
  const completed = existing
    .filter(a => a.status === 'completed')
    .sort((a, b) => a.dayNumber - b.dayNumber || (a.sectionNumber || 1) - (b.sectionNumber || 1));
  const pending = existing
    .filter(a => a.status === 'draft' || a.status === 'approved')
    .sort((a, b) => a.dayNumber - b.dayNumber || (a.sectionNumber || 1) - (b.sectionNumber || 1) || a.startPdfPage - b.startPdfPage);

  const { sectionsPerDay, postingTime: primaryTime, postingTimes } = normalizeBookPostingSchedule(updatedBook);
  const baseDayNumber = completed.length > 0 ? Math.max(...completed.map(a => a.dayNumber)) + 1 : 1;

  // Option A: Re-partition remaining unread pages across the updated durationDays & sectionsPerDay
  if (params.repartitionRemaining) {
    const highestCompletedPage = completed.length > 0
      ? Math.max(...completed.map(a => a.endPdfPage))
      : updatedBook.startPage - 1;
    const startFromPage = Math.max(
      updatedBook.startPage,
      updatedBook.currentPage || updatedBook.startPage,
      highestCompletedPage + 1
    );

    if (startFromPage <= updatedBook.endPage) {
      const pages = await listBookPages(userId, updatedBook.id, updatedBook.startPage, updatedBook.endPage);
      const hasExtractedRange = pages.some(p => p.pdfPage >= startFromPage && p.pdfPage <= updatedBook.endPage);

      if (hasExtractedRange) {
        for (const oldPending of pending) {
          await cancelBookPublishJob(userId, oldPending.id).catch(() => undefined);
        }

        const plan = await generateConceptReadingPlan({
          book: { ...updatedBook, postingTime: primaryTime, postingTimes, sectionsPerDay },
          pages,
          sectionsPerDay,
          postingTimes,
          preferredProvider: params.preferredProvider,
          startFromPage,
        });

        const adjustedAssignments = plan.assignments.map((item, idx) => {
          const dayOffset = Math.floor(idx / sectionsPerDay);
          const dayNumber = baseDayNumber + dayOffset;
          const sectionNumber = (idx % sectionsPerDay) + 1;
          const scheduledDate = addCalendarDays(updatedBook.startDate, dayOffset);
          const postingTime = postingTimes[sectionNumber - 1] || primaryTime;
          return {
            ...item,
            dayNumber,
            sectionNumber,
            scheduledDate,
            postingTime,
            scheduledDeliveryAt: getDeliveryZonedTimestamp(scheduledDate, postingTime, updatedBook.timezone || 'Africa/Addis_Ababa'),
            rationale: `Day ${dayNumber}${sectionsPerDay > 1 ? ` · Part ${sectionNumber}` : ''}: ${item.concepts[0]?.title || 'Reading'} (PDF pages ${item.startPdfPage}–${item.endPdfPage}).`,
            updatedAt: Date.now(),
          };
        });

        await replacePendingAssignments(userId, updatedBook.id, adjustedAssignments);
        const all = await listBookAssignments(userId, updatedBook.id);
        return {
          assignments: all,
          rescheduledCount: adjustedAssignments.length,
          repartitioned: true,
        };
      }
    }
  }

  // Option B: Reschedule all pending assignments sequentially across the new start date,
  // parts/day, posting times, and timezone while keeping existing concept breakdowns.
  if (pending.length === 0) {
    return {
      assignments: completed,
      rescheduledCount: 0,
      repartitioned: false,
    };
  }

  const now = Date.now();
  const updatedPending: BookAssignmentRecord[] = [];
  for (let idx = 0; idx < pending.length; idx += 1) {
    const item = pending[idx];
    const dayOffset = Math.floor(idx / sectionsPerDay);
    const dayNumber = baseDayNumber + dayOffset;
    const sectionNumber = (idx % sectionsPerDay) + 1;
    const scheduledDate = addCalendarDays(updatedBook.startDate, dayOffset);
    const postingTime = postingTimes[sectionNumber - 1] || primaryTime;

    const nextAssignment: BookAssignmentRecord = {
      ...item,
      dayNumber,
      sectionNumber,
      scheduledDate,
      postingTime,
      scheduledDeliveryAt: getDeliveryZonedTimestamp(scheduledDate, postingTime, updatedBook.timezone || 'Africa/Addis_Ababa'),
      deliveryStatus: item.status === 'approved' ? 'scheduled' : item.deliveryStatus || 'pending',
      deliveryState: item.status === 'approved' ? 'ready' : item.deliveryState || 'pending',
      updatedAt: now,
    };

    await updateBookAssignment(nextAssignment);
    if (nextAssignment.status === 'approved') {
      try {
        await rescheduleBookPublishJob(userId, updatedBook, nextAssignment, scheduledDate, postingTime);
      } catch {
        try {
          await upsertBookPublishJob(updatedBook, nextAssignment);
        } catch {
          // Non-fatal fallback
        }
      }
    }
    updatedPending.push(nextAssignment);
  }

  return {
    assignments: [...completed, ...updatedPending].sort(
      (a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.startPdfPage - b.startPdfPage
    ),
    rescheduledCount: updatedPending.length,
    repartitioned: false,
  };
}
