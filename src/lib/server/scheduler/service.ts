import { randomUUID } from 'crypto';
import { listBookAssignments, updateBookAssignment } from '../bookAssignments';
import { getBook, listBookPages, updateBook } from '../books';
import { generateAssignmentStudyNotes } from '../studyNotes';
import {
  deliverLessonToChannel,
  redactBotToken,
  sendTelegramTextToChannel,
  TelegramClientError,
} from '../telegram';
import {
  acquireSchedulerDistributedLock,
  claimLessonForGenerating,
  claimLessonForSending,
  computeScheduledDeliveryTimestamp,
  deriveCanonicalDeliveryState,
  getDeliveryQueueDiagnostics,
  markLessonDelivered,
  markLessonFailed,
  markLessonReady,
  queryDueLessons,
  recordDeliveryLog,
  recoverStaleLessons,
  renewSchedulerDistributedLock,
  releaseSchedulerDistributedLock,
  type DeliveryTriggerType,
} from '../telegram/deliveryQueue';
import { prepareAutomaticBookPublishing } from '../autoBookPublishing';
import {
  claimDueScheduledMessages,
  countFailedScheduledMessages,
  updateScheduledMessage,
} from './scheduledMessages';
import { countFailedBriefDeliveries, processDueBriefs } from './briefs';
import type { SchedulerExecutionResult, SchedulerTriggerType } from './types';
import type { BookAssignmentRecord, BookRecord } from '../../books/types';

let isCycleRunning = false;

function toDeliveryTrigger(trigger: SchedulerTriggerType): DeliveryTriggerType {
  return trigger === 'manual' ? 'manual_send' : trigger;
}

export function isSchedulerCycleRunning(): boolean {
  return isCycleRunning;
}

export function _resetSchedulerCycleForTest(): void {
  isCycleRunning = false;
}

function createEmptyResult(now: number, triggerType: SchedulerTriggerType): SchedulerExecutionResult {
  return {
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    triggerType,
    errors: [],
    unresolved: { bookJobs: 0, scheduledMessages: 0, briefs: 0, telegramDeliveries: 0 },
    coursesAdvanced: 0,
    bookJobs: { claimed: 0, completed: 0, retried: 0, failed: 0, alreadyCompleted: 0 },
    scheduledMessages: { claimed: 0, completed: 0, retried: 0, failed: 0 },
    durationMs: 0,
  };
}

/**
 * Advances the course reading pointer ONLY once every active lesson belonging to
 * the delivered study day (`dayNumber`) has been delivered.
 */
async function advanceCourseScheduleIfDayComplete(
  book: BookRecord,
  deliveredAssignment: BookAssignmentRecord,
  assignments: BookAssignmentRecord[],
): Promise<{ book: BookRecord; advanced: boolean }> {
  const activeDayLessons = assignments.filter(
    item => item.dayNumber === deliveredAssignment.dayNumber && item.status !== 'superseded',
  );
  const allDayLessonsDelivered = activeDayLessons.every(
    item =>
      item.id === deliveredAssignment.id ||
      item.status === 'completed' ||
      deriveCanonicalDeliveryState(item) === 'delivered',
  );

  if (!allDayLessonsDelivered) {
    return { book, advanced: false };
  }

  const maxDayEndPage = Math.max(
    deliveredAssignment.endPdfPage,
    ...activeDayLessons.map(item => item.endPdfPage),
  );
  const nextCurrentPage = Math.min(book.endPage + 1, Math.max(book.currentPage, maxDayEndPage + 1));
  const nextStatus = nextCurrentPage > book.endPage ? 'ready' : book.status;

  if (nextCurrentPage === book.currentPage && nextStatus === book.status) {
    return { book, advanced: false };
  }

  const updatedBook = await updateBook({
    ...book,
    currentPage: nextCurrentPage,
    status: nextStatus,
    updatedAt: Date.now(),
  });
  return { book: updatedBook, advanced: true };
}

/**
 * Prepares a `pending` due lesson (or a lesson missing `hasContent`/`studyNotes`) into `ready` state.
 * Returns updated assignment record if ready, or `null` if it could not be prepared right now.
 */
async function prepareDuePendingLesson(
  book: BookRecord,
  lesson: BookAssignmentRecord,
  now: number,
  triggerType: SchedulerTriggerType,
): Promise<{ assignment: BookAssignmentRecord | null; failedPermanent: boolean; failedRetryable: boolean }> {
  const startMs = Date.now();
  const state = deriveCanonicalDeliveryState(lesson);
  const needsContent = !lesson.hasContent || (!lesson.studyNotes && lesson.status === 'draft');

  if (state !== 'pending' && !needsContent) {
    return { assignment: lesson, failedPermanent: false, failedRetryable: false };
  }

  if (state === 'pending') {
    const claimedGen = await claimLessonForGenerating(lesson.id, Date.now());
    if (!claimedGen) {
      return { assignment: null, failedPermanent: false, failedRetryable: false };
    }
  }

  const scheduledAt = lesson.scheduledDeliveryAt ?? computeScheduledDeliveryTimestamp(lesson, book);
  const pages = await listBookPages(lesson.userId, lesson.id ? lesson.bookId : book.id, lesson.startPdfPage, lesson.endPdfPage);

  if (!pages.length) {
    if (book.extractionStatus !== 'completed') {
      // Extraction hasn't completed yet; return cleanly to `pending` so preparation handles it without false errors.
      await updateBookAssignment({
        ...lesson,
        deliveryState: 'pending',
        deliveryStatus: 'pending',
        scheduledDeliveryAt: scheduledAt,
        updatedAt: Date.now(),
      }).catch(() => undefined);
      return { assignment: null, failedPermanent: false, failedRetryable: false };
    }

    const msg = `No extracted PDF page text found for assignment pages ${lesson.startPdfPage}-${lesson.endPdfPage}.`;
    const failRes = await markLessonFailed(
      lesson.id,
      { errorMessage: msg, isPermanent: true, isUncertain: false },
      Date.now(),
    );
    await recordDeliveryLog({
      userId: lesson.userId,
      courseId: book.id,
      lessonId: lesson.id,
      triggerType: toDeliveryTrigger(triggerType),
      attemptNumber: failRes.attemptNumber,
      deliveryResult: 'failed',
      telegramMessageIds: [],
      errorCode: 'MISSING_CONTENT',
      errorDetails: msg,
      isPermanentError: true,
      retryAfterSeconds: null,
      durationMs: Date.now() - startMs,
    });
    return { assignment: null, failedPermanent: true, failedRetryable: false };
  }

  try {
    let studyNotes = lesson.studyNotes;
    if (!studyNotes) {
      const generated = await generateAssignmentStudyNotes({ book, assignment: lesson, pages });
      studyNotes = generated.studyNotes;
    }

    await markLessonReady(lesson.id, scheduledAt, Date.now(), {
      studyNotes,
      status: lesson.status === 'draft' ? 'approved' : lesson.status,
      hasContent: true,
      scheduledDeliveryAt: scheduledAt,
    });

    const refreshed = (await listBookAssignments(lesson.userId, book.id)).find(item => item.id === lesson.id) || {
      ...lesson,
      studyNotes,
      status: lesson.status === 'draft' ? 'approved' : lesson.status,
      deliveryState: 'ready' as const,
      deliveryStatus: 'scheduled' as const,
      hasContent: true,
      scheduledDeliveryAt: scheduledAt,
    };
    return { assignment: refreshed, failedPermanent: false, failedRetryable: false };
  } catch (genErr: unknown) {
    const errMsg = redactBotToken(genErr instanceof Error ? genErr.message : 'Study note generation failed.');
    const failRes = await markLessonFailed(
      lesson.id,
      { errorMessage: errMsg, isPermanent: false, isUncertain: false },
      Date.now(),
    );
    await recordDeliveryLog({
      userId: lesson.userId,
      courseId: book.id,
      lessonId: lesson.id,
      triggerType: toDeliveryTrigger(triggerType),
      attemptNumber: failRes.attemptNumber,
      deliveryResult: failRes.scheduledRetryAt ? 'retry_scheduled' : 'failed',
      telegramMessageIds: [],
      errorCode: 'CONTENT_GENERATION_FAILED',
      errorDetails: errMsg,
      isPermanentError: false,
      retryAfterSeconds: null,
      durationMs: Date.now() - startMs,
    });
    return {
      assignment: null,
      failedPermanent: !failRes.scheduledRetryAt,
      failedRetryable: Boolean(failRes.scheduledRetryAt),
    };
  }
}

/**
 * Authoritative single execution cycle that recovers stale states, acquires the
 * distributed PostgreSQL advisory lock, and delivers all due lessons, scheduled
 * messages, and briefs to the configured single Telegram channel.
 */
export async function runScheduledDeliveryCycle(
  now: number = Date.now(),
  triggerType: SchedulerTriggerType = 'scheduler',
): Promise<SchedulerExecutionResult> {
  if (isCycleRunning) {
    console.log(`[Scheduler] ⚠️ In-process execution guard active at ${new Date(now).toISOString()}; skipping ${triggerType} tick.`);
    return {
      ...createEmptyResult(now, triggerType),
      skipped: true,
      lockSkipped: true,
      lockReason: 'in_process_guard',
    };
  }

  isCycleRunning = true;
  const startTime = Date.now();
  const lockOwnerId = `pid-${process.pid}-${randomUUID().slice(0, 8)}`;
  const result = createEmptyResult(now, triggerType);
  let distributedLockAcquired = false;
  let cycleFatalError: string | null = null;
  let leaseHeartbeat: ReturnType<typeof setInterval> | null = null;

  try {
    const lockRes = await acquireSchedulerDistributedLock(lockOwnerId, now);
    if (!lockRes.acquired) {
      console.log(`[Scheduler] 🔒 Distributed Postgres advisory lock held (${lockRes.reason}); skipping ${triggerType} tick.`);
      return {
        ...createEmptyResult(now, triggerType),
        skipped: true,
        lockSkipped: true,
        lockReason: lockRes.reason || 'distributed_lock_held',
        durationMs: Date.now() - startTime,
      };
    }
    distributedLockAcquired = true;

    // Keep the database lease alive while this cycle runs. The advisory lock
    // serializes lease acquisition; the heartbeat prevents a long send or AI
    // preparation step from letting another process take over mid-cycle.
    leaseHeartbeat = setInterval(() => {
      void renewSchedulerDistributedLock(lockOwnerId, Date.now()).then(renewed => {
        if (!renewed) {
          console.error('[SchedulerLock] Lost or could not refresh the distributed scheduler lease.');
        }
      });
    }, 30_000);
    leaseHeartbeat.unref?.();

    console.log(`[Scheduler] 🕒 Running ${triggerType} cycle at ${new Date(now).toISOString()}...`);

    // ── 1. Stale-State Recovery (> 5 min in `generating` or `sending`) ──
    try {
      const recovery = await recoverStaleLessons(now);
      result.recoveredStale = recovery;
      if (recovery.recoveredGenerating > 0 || recovery.markedUncertainSending > 0) {
        console.warn(
          `[Scheduler] 🛠️ Recovered stale lessons: generating->pending=${recovery.recoveredGenerating}, sending->uncertain/failed=${recovery.markedUncertainSending}`,
        );
      }
    } catch (recErr: unknown) {
      const msg = recErr instanceof Error ? recErr.message : String(recErr);
      console.error('[Scheduler] ❌ Stale lesson recovery error:', msg);
      result.errors.push(`Stale recovery failed: ${msg}`);
    }

    // ── 2. Query Indexed Due / Retryable Lessons ──────────────────────
    let dueLessons: BookAssignmentRecord[] = [];
    try {
      const rawDue = await queryDueLessons(now, 25);
      // Prepare due lessons that still need content before any Telegram send can
      // occupy the worker on network I/O. Each preparation is independently claimed.
      dueLessons = [...rawDue].sort((a, b) => {
        const aNeedsPreparation = !a.hasContent || deriveCanonicalDeliveryState(a) === 'pending' ? 0 : 1;
        const bNeedsPreparation = !b.hasContent || deriveCanonicalDeliveryState(b) === 'pending' ? 0 : 1;
        return aNeedsPreparation - bNeedsPreparation;
      });
      if (dueLessons.length > 0) {
        console.log(`[Scheduler] 📚 Found ${dueLessons.length} due or retryable lesson(s)`);
      }
    } catch (queryErr: unknown) {
      const msg = queryErr instanceof Error ? queryErr.message : String(queryErr);
      console.error('[Scheduler] ❌ Error querying due lessons:', msg);
      result.errors.push(`Querying due lessons failed: ${msg}`);
    }

    for (const lesson of dueLessons) {
      let currentBook: BookRecord | null = null;
      let currentAssignments: BookAssignmentRecord[] = [];

      try {
        currentBook = await getBook(lesson.userId, lesson.bookId);
        currentAssignments = currentBook ? await listBookAssignments(lesson.userId, lesson.bookId) : [];
        const latestLesson = currentAssignments.find(item => item.id === lesson.id) || lesson;

        if (!currentBook) {
          await updateBookAssignment({
            ...latestLesson,
            status: 'superseded',
            deliveryStatus: 'cancelled',
            nextRetryAt: null,
            updatedAt: Date.now(),
          }).catch(() => undefined);
          continue;
        }

        // Idempotency safeguard: never resend already delivered lessons
        if (latestLesson.status === 'completed' || deriveCanonicalDeliveryState(latestLesson) === 'delivered') {
          await markLessonDelivered(latestLesson.id, latestLesson.telegramMessageIds || [], Date.now()).catch(() => undefined);
          result.bookJobs.alreadyCompleted++;
          continue;
        }

        // Skip uncertain deliveries from automatic resend
        if (latestLesson.deliveryUncertain) {
          console.warn(`[Scheduler] ⚠️ Skipping lesson ${latestLesson.id} (Day ${latestLesson.dayNumber}) marked delivery_uncertain.`);
          result.bookJobs.failed++;
          continue;
        }

        // Ensure content exists cleanly before claiming for delivery
        const prepared = await prepareDuePendingLesson(currentBook, latestLesson, Date.now(), triggerType);
        if (!prepared.assignment) {
          if (prepared.failedRetryable) result.bookJobs.retried++;
          else if (prepared.failedPermanent) result.bookJobs.failed++;
          continue;
        }

        const claimed = await claimLessonForSending(prepared.assignment.id, Date.now());
        if (!claimed) {
          console.log(`[Scheduler] ⏭️ Lesson ${lesson.id} (Day ${lesson.dayNumber}) already claimed by another worker; skipping.`);
          continue;
        }

        result.bookJobs.claimed++;
        const pages = await listBookPages(claimed.userId, claimed.bookId, claimed.startPdfPage, claimed.endPdfPage);
        if (!pages.length) {
          const missingMsg = `No extracted PDF page text found for pages ${claimed.startPdfPage}-${claimed.endPdfPage}.`;
          await markLessonFailed(claimed.id, { errorMessage: missingMsg, isPermanent: true, isUncertain: false }, Date.now());
          await recordDeliveryLog({
            userId: claimed.userId,
            courseId: currentBook.id,
            lessonId: claimed.id,
            triggerType: toDeliveryTrigger(triggerType),
            attemptNumber: (claimed.retryCount || 0) + 1,
            deliveryResult: 'failed',
            telegramMessageIds: [],
            errorCode: 'MISSING_CONTENT',
            errorDetails: missingMsg,
            isPermanentError: true,
            retryAfterSeconds: null,
            durationMs: 0,
          });
          result.bookJobs.failed++;
          continue;
        }

        const previous = currentAssignments.find(item => item.dayNumber === claimed.dayNumber - 1);
        console.log(`[Scheduler] 🚀 Delivering Day ${claimed.dayNumber} ("${currentBook.title}") [${triggerType}]...`);

        const delivery = await deliverLessonToChannel({
          userId: claimed.userId,
          book: currentBook,
          assignment: claimed,
          pages,
          previousAssignment: previous,
          triggerType: toDeliveryTrigger(triggerType),
          requireApproved: false,
          alreadyClaimed: true,
        });

        console.log(
          `[Scheduler] ✅ Delivered Day ${claimed.dayNumber} of "${currentBook.title}". Telegram IDs: [${delivery.telegramMessageIds.join(', ')}]`,
        );
        result.bookJobs.completed++;

        // Re-read assignments so course day advancement checks accurate persisted statuses
        const refreshedAssignments = await listBookAssignments(claimed.userId, currentBook.id);
        const advResult = await advanceCourseScheduleIfDayComplete(currentBook, claimed, refreshedAssignments);
        let updatedBook = advResult.book;
        if (advResult.advanced) {
          result.coursesAdvanced = (result.coursesAdvanced || 0) + 1;
        }

        // If every page in this section was blank/illustration, advance immediately to the next study day if ready
        const isEntirelyBlank = pages.every(p => !p.text?.trim() || p.method === 'empty');
        if (isEntirelyBlank) {
          const nextAssignment = refreshedAssignments.find(
            item =>
              item.dayNumber === claimed.dayNumber + 1 &&
              item.status !== 'completed' &&
              item.status !== 'superseded' &&
              !item.deliveryUncertain,
          );
          if (nextAssignment) {
            const nextPrepared = await prepareDuePendingLesson(updatedBook, nextAssignment, Date.now(), triggerType);
            const nextClaimed = nextPrepared.assignment
              ? await claimLessonForSending(nextPrepared.assignment.id, Date.now())
              : null;
            if (nextClaimed) {
              const nextPages = await listBookPages(nextClaimed.userId, updatedBook.id, nextClaimed.startPdfPage, nextClaimed.endPdfPage);
              if (nextPages.length > 0) {
                try {
                  console.log(`[Scheduler] ⏩ Auto-advancing from blank Day ${claimed.dayNumber} to Day ${nextClaimed.dayNumber}...`);
                  await deliverLessonToChannel({
                    userId: nextClaimed.userId,
                    book: updatedBook,
                    assignment: nextClaimed,
                    pages: nextPages,
                    previousAssignment: claimed,
                    triggerType: toDeliveryTrigger(triggerType),
                    alreadyClaimed: true,
                  });
                  result.bookJobs.completed++;
                  const afterNext = await listBookAssignments(nextClaimed.userId, updatedBook.id);
                  const nextAdv = await advanceCourseScheduleIfDayComplete(updatedBook, nextClaimed, afterNext);
                  updatedBook = nextAdv.book;
                  if (nextAdv.advanced) {
                    result.coursesAdvanced = (result.coursesAdvanced || 0) + 1;
                  }
                } catch (nextErr: unknown) {
                  const nextMsg = nextErr instanceof Error ? nextErr.message : String(nextErr);
                  console.warn('[Scheduler] Auto-advance next assignment warning:', nextMsg);
                }
              }
            }
          }
        }
      } catch (lessonErr: unknown) {
        const errMsg = redactBotToken(lessonErr instanceof Error ? lessonErr.message : 'Publishing failed');
        console.error(`[Scheduler] ❌ Delivery failure for lesson ${lesson.id}:`, errMsg);

        // `deliverLessonToChannel` already called `markLessonFailed` + `recordDeliveryLog` when claimed.
        // Inspect current persisted row to report whether a retry was scheduled or permanent failure occurred.
        const updatedList = await listBookAssignments(lesson.userId, lesson.bookId).catch(() => []);
        const persisted = updatedList.find(item => item.id === lesson.id);

        if (persisted && deriveCanonicalDeliveryState(persisted) === 'sending') {
          // Edge guard: if failure happened outside deliverLessonToChannel while state was `sending`, unlock cleanly
          const isPermanent = lessonErr instanceof TelegramClientError && lessonErr.isPermanent;
          const failRes = await markLessonFailed(
            lesson.id,
            { errorMessage: errMsg, isPermanent, isUncertain: false },
            Date.now(),
          );
          await recordDeliveryLog({
            userId: lesson.userId,
            courseId: lesson.bookId,
            lessonId: lesson.id,
            triggerType: toDeliveryTrigger(triggerType),
            attemptNumber: failRes.attemptNumber,
            deliveryResult: failRes.scheduledRetryAt ? 'retry_scheduled' : 'failed',
            telegramMessageIds: [],
            errorCode: isPermanent ? 'PERMANENT_DELIVERY_ERROR' : 'TEMPORARY_DELIVERY_ERROR',
            errorDetails: errMsg,
            isPermanentError: isPermanent,
            retryAfterSeconds: null,
            durationMs: 0,
          });
          if (failRes.scheduledRetryAt) result.bookJobs.retried++;
          else result.bookJobs.failed++;
        } else if (persisted?.nextRetryAt && !persisted.deliveryUncertain) {
          console.log(
            `[Scheduler] 🔁 Retry #${(persisted.retryCount || 0) + 1} scheduled for lesson ${lesson.id} at ${new Date(persisted.nextRetryAt).toISOString()}`,
          );
          result.bookJobs.retried++;
        } else {
          result.bookJobs.failed++;
        }
      }
    }

    // ── 3. Automatic Book Publishing Preparation ──────────────────────
    try {
      result.automaticPreparation = await prepareAutomaticBookPublishing(now);
      if (result.automaticPreparation?.status && result.automaticPreparation.status !== 'idle') {
        console.log('[Scheduler] 📖 Automatic book preparation result:', result.automaticPreparation);
      }
    } catch (prepErr: unknown) {
      const msg = prepErr instanceof Error ? prepErr.message : String(prepErr);
      console.error('[Scheduler] ⚠️ Automatic book preparation error (non-fatal):', msg);
      result.errors.push(`Automatic book preparation failed: ${msg}`);
    }

    // ── 4. Process Due Scheduled Messages ─────────────────────────────
    let dueMessages: Awaited<ReturnType<typeof claimDueScheduledMessages>> = [];
    try {
      dueMessages = await claimDueScheduledMessages(now);
      result.scheduledMessages.claimed = dueMessages.length;
      if (dueMessages.length > 0) {
        console.log(`[Scheduler] ✉️ Claimed ${dueMessages.length} due scheduled message(s)`);
      }
    } catch (claimMsgErr: unknown) {
      const msg = claimMsgErr instanceof Error ? claimMsgErr.message : String(claimMsgErr);
      console.error('[Scheduler] ❌ Error claiming due scheduled messages:', msg);
      result.errors.push(`Claiming scheduled messages failed: ${msg}`);
    }

    for (const msg of dueMessages) {
      const msgStart = Date.now();
      try {
        console.log(`[Scheduler] 🚀 Dispatching scheduled message ${msg.id} (${msg.type})...`);

        let payload = msg.content;
        if (msg.type === 'daily_plan') {
          payload = `📅 *NightPlanner Daily Schedule*\n\n${msg.content}`;
        } else if (msg.type === 'weekly_report') {
          payload = `📊 *NightPlanner Weekly Report*\n\n${msg.content}`;
        }

        const telegramRes = await sendTelegramTextToChannel(payload, msg.userId, {
          courseId: typeof msg.metadata?.bookId === 'string' ? msg.metadata.bookId : null,
          lessonId: msg.id,
          triggerType: toDeliveryTrigger(triggerType),
          skipFailureLog: true,
        });

        await updateScheduledMessage({
          ...msg,
          status: 'completed',
          telegramMessageIds: [telegramRes.messageId],
          lastError: '',
        });

        console.log(`[Scheduler] ✅ Delivered scheduled message ${msg.id}. Message ID: ${telegramRes.messageId}`);
        result.scheduledMessages.completed++;
      } catch (msgErr: unknown) {
        const errMsg = redactBotToken(msgErr instanceof Error ? msgErr.message : 'Message dispatch failed');
        console.error(`[Scheduler] ❌ Failed to dispatch scheduled message ${msg.id}:`, errMsg);
        const sendFailure = msgErr as Error & {
          uncertain?: boolean;
          isUncertain?: boolean;
          isPermanent?: boolean;
          transient?: boolean;
          retryAfter?: number;
          retryAfterSeconds?: number | null;
          messageIds?: number[];
          partialMessageIds?: number[];
        };
        const messageIds =
          sendFailure.partialMessageIds?.length
            ? sendFailure.partialMessageIds
            : sendFailure.messageIds?.length
              ? sendFailure.messageIds
              : msg.telegramMessageIds;
        const isUncertain = Boolean(sendFailure.isUncertain || sendFailure.uncertain || (messageIds?.length || 0) > 0);
        const isPermanent = Boolean(sendFailure.isPermanent);

        if (isUncertain || isPermanent || msg.attemptCount >= msg.maxAttempts) {
          await updateScheduledMessage({
            ...msg,
            status: 'failed',
            telegramMessageIds: messageIds || [],
            lastError: isUncertain
              ? `Delivery status is uncertain; check Telegram before retrying. ${errMsg}`
              : errMsg,
          });
          result.scheduledMessages.failed++;
        } else {
          const retryDelayMs = Math.min(60 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.max(0, msg.attemptCount - 1)));
          const retryAfterSec = sendFailure.retryAfterSeconds ?? sendFailure.retryAfter ?? 0;
          const retryAt = retryAfterSec > 0
            ? Date.now() + (retryAfterSec + 2) * 1000
            : Date.now() + retryDelayMs;
          await updateScheduledMessage({
            ...msg,
            status: 'scheduled',
            scheduledAt: retryAt,
            lastError: `Temporary error: ${errMsg}. Scheduled retry at ${new Date(retryAt).toISOString()}`,
          });
          console.log(`[Scheduler] 🔁 Rescheduled message ${msg.id} for retry at ${new Date(retryAt).toISOString()}`);
          result.scheduledMessages.retried++;
        }

        await recordDeliveryLog({
          userId: msg.userId,
          courseId: typeof msg.metadata?.bookId === 'string' ? msg.metadata.bookId : null,
          lessonId: msg.id,
          triggerType: toDeliveryTrigger(triggerType),
          attemptNumber: msg.attemptCount,
          deliveryResult: isUncertain ? 'uncertain' : !isPermanent && msg.attemptCount < msg.maxAttempts ? 'retry_scheduled' : 'failed',
          telegramMessageIds: messageIds || [],
          errorCode: isUncertain ? 'UNCERTAIN_MESSAGE_DELIVERY' : isPermanent ? 'PERMANENT_MESSAGE_ERROR' : 'TEMPORARY_MESSAGE_ERROR',
          errorDetails: errMsg,
          isPermanentError: isPermanent,
          retryAfterSeconds: sendFailure.retryAfterSeconds ?? sendFailure.retryAfter ?? null,
          durationMs: Date.now() - msgStart,
        }).catch(() => undefined);
      }
    }

    // ── 5. Process Morning & Evening Telegram Briefs ─────────────────
    try {
      result.briefs = await processDueBriefs(now);
      if (result.briefs && (result.briefs.completed > 0 || result.briefs.retried > 0 || result.briefs.failed > 0)) {
        console.log(`[Scheduler] 🌅 Briefs processing result:`, result.briefs);
      }
    } catch (briefsErr: unknown) {
      const msg = briefsErr instanceof Error ? briefsErr.message : String(briefsErr);
      console.error('[Scheduler] ❌ Error processing due briefs:', msg);
      result.errors.push(`Processing scheduled briefs failed: ${msg}`);
    }

    // ── 6. Queue Diagnostics & Unresolved Counts ──────────────────────
    try {
      const [queueDiag, failedScheduledMessages, failedBriefs] = await Promise.all([
        getDeliveryQueueDiagnostics(),
        countFailedScheduledMessages(),
        countFailedBriefDeliveries(),
      ]);
      result.unresolved = {
        bookJobs: queueDiag.failedCount,
        scheduledMessages: failedScheduledMessages,
        briefs: failedBriefs,
        telegramDeliveries: queueDiag.uncertainCount,
      };
    } catch (statusErr: unknown) {
      const msg = statusErr instanceof Error ? statusErr.message : String(statusErr);
      console.error('[Scheduler] ❌ Could not inspect unresolved delivery diagnostics:', msg);
      result.errors.push(`Could not inspect unresolved delivery diagnostics: ${msg}`);
    }
  } catch (outerErr: unknown) {
    cycleFatalError = outerErr instanceof Error ? outerErr.message : String(outerErr);
    result.errors.push(cycleFatalError);
  } finally {
    isCycleRunning = false;
    if (leaseHeartbeat) clearInterval(leaseHeartbeat);
    result.durationMs = Date.now() - startTime;
    if (distributedLockAcquired) {
      await releaseSchedulerDistributedLock(lockOwnerId, {
        tickAt: now,
        durationMs: result.durationMs,
        lastError: cycleFatalError || (result.errors.length ? result.errors[0] : null),
        successful: result.errors.length === 0,
      });
    }
    if (
      dueLessonsLogged(result) ||
      result.errors.length > 0 ||
      (result.recoveredStale && (result.recoveredStale.recoveredGenerating > 0 || result.recoveredStale.markedUncertainSending > 0))
    ) {
      console.log(`[Scheduler] 🏁 Completed ${triggerType} cycle in ${result.durationMs}ms:`, {
        bookJobs: result.bookJobs,
        coursesAdvanced: result.coursesAdvanced,
        scheduledMessages: result.scheduledMessages,
        briefs: result.briefs,
        recoveredStale: result.recoveredStale,
        errorCount: result.errors.length,
      });
    }
  }

  return result;
}

function dueLessonsLogged(res: SchedulerExecutionResult): boolean {
  return (
    res.bookJobs.claimed > 0 ||
    res.bookJobs.alreadyCompleted > 0 ||
    res.scheduledMessages.claimed > 0 ||
    Boolean(res.briefs && res.briefs.processed > 0)
  );
}
