import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  initScheduler,
  stopScheduler,
  getSchedulerStatus,
  runScheduledDeliveryCycle,
  createScheduledMessage,
  claimDueScheduledMessages,
  listScheduledMessages,
  deleteScheduledMessage,
  updateScheduledMessage,
  _resetSchedulerCycleForTest,
} from './scheduler';
import { zonedDateTimeToTimestamp } from './bookScheduler';
import * as telegramModule from './telegram';
import * as autoPublishModule from './autoBookPublishing';
import * as briefsModule from './scheduler/briefs';

describe('Background Scheduler & Automatic Telegram Delivery Suite', () => {
  beforeEach(() => {
    stopScheduler();
    _resetSchedulerCycleForTest();
    vi.restoreAllMocks();
    vi.spyOn(autoPublishModule, 'prepareAutomaticBookPublishing').mockResolvedValue({ status: 'idle' });
    vi.spyOn(briefsModule, 'processDueBriefs').mockResolvedValue({ processed: 0, completed: 0, skipped: 0, retried: 0, failed: 0 });
  });

  afterEach(() => {
    stopScheduler();
    _resetSchedulerCycleForTest();
    vi.restoreAllMocks();
  });

  describe('1. Scheduler Lifecycle & Singleton Guard', () => {
    it('initializes the background scheduler exactly once per process', () => {
      const status1 = initScheduler({ runImmediately: false });
      expect(status1.initialized).toBe(true);
      expect(status1.running).toBe(true);
      expect(status1.cronExpression).toBe('*/30 * * * * *');

      // Calling initScheduler again returns the same running status without duplicating
      const status2 = initScheduler({ runImmediately: false });
      expect(status2.initialized).toBe(true);
      expect(status2.running).toBe(true);
      expect(status2.pid).toBe(status1.pid);

      stopScheduler();
      const status3 = getSchedulerStatus();
      expect(status3.running).toBe(false);
    });
  });

  describe('2. Timezone & Scheduling Timestamp Calculation', () => {
    it('accurately computes UTC timestamps for different timezones', () => {
      // Addis Ababa is UTC+3 all year round (no DST)
      const tsAddis = zonedDateTimeToTimestamp('2026-10-15', '09:00', 'Africa/Addis_Ababa');
      const dateAddis = new Date(tsAddis);
      expect(dateAddis.toISOString()).toBe('2026-10-15T06:00:00.000Z');

      // UTC
      const tsUtc = zonedDateTimeToTimestamp('2026-10-15', '09:00', 'UTC');
      const dateUtc = new Date(tsUtc);
      expect(dateUtc.toISOString()).toBe('2026-10-15T09:00:00.000Z');

      // Validation of invalid dates/times
      expect(() => zonedDateTimeToTimestamp('invalid-date', '09:00', 'UTC')).toThrow();
      expect(() => zonedDateTimeToTimestamp('2026-10-15', '25:00', 'UTC')).toThrow();
    });
  });

  describe('3. Scheduled Message Claiming & Overdue Recovery', () => {
    const testUserId = `user_test_${Date.now()}`;

    it('claims only due messages and skips future scheduled messages', async () => {
      const now = Date.now();

      // Message 1: Due in past (overdue)
      const overdueMsg = await createScheduledMessage({
        userId: testUserId,
        type: 'custom_message',
        content: 'Overdue message test',
        scheduledAt: now - 60000,
      });

      // Message 2: Scheduled in the future (not due)
      const futureMsg = await createScheduledMessage({
        userId: testUserId,
        type: 'custom_message',
        content: 'Future message test',
        scheduledAt: now + 3600000,
      });

      const claimed = await claimDueScheduledMessages(now);
      const claimedIds = claimed.map(c => c.id);

      expect(claimedIds).toContain(overdueMsg.id);
      expect(claimedIds).not.toContain(futureMsg.id);

      // Clean up
      await deleteScheduledMessage(overdueMsg.id, testUserId);
      await deleteScheduledMessage(futureMsg.id, testUserId);
    });

    it('marks stale processing messages uncertain instead of risking a duplicate send', async () => {
      const now = Date.now();
      const staleTime = now - 15 * 60 * 1000; // 15 mins ago (stale > 10 mins)

      const interruptedMsg = await createScheduledMessage({
        userId: testUserId,
        type: 'custom_message',
        content: 'Interrupted message test',
        scheduledAt: staleTime,
      });

      // Simulate it was stuck in 'processing' before server restarted
      await updateScheduledMessage({
        ...interruptedMsg,
        status: 'processing',
        attemptCount: 1,
        updatedAt: staleTime,
      });

      // Stale processing may already have been accepted by Telegram; do not resend.
      const claimed = await claimDueScheduledMessages(now);
      const found = claimed.find(c => c.id === interruptedMsg.id);

      expect(found).toBeUndefined();
      const all = await listScheduledMessages(testUserId);
      const updated = all.find(message => message.id === interruptedMsg.id);
      expect(updated?.status).toBe('failed');
      expect(updated?.lastError).toContain('delivery status is uncertain');

      // Clean up
      await deleteScheduledMessage(interruptedMsg.id, testUserId);
    });
  });

  describe('4. Automatic Processing & Error Isolation', () => {
    const testUserId = `user_worker_${Date.now()}`;

    it('processes due messages, sends via Telegram, and isolates errors', async () => {
      const now = Date.now();

      // Mock Telegram sender
      const sendSpy = vi.spyOn(telegramModule, 'sendTelegramTextToChannel').mockImplementation(async (text: string) => {
        if (text.includes('FAIL_ME')) {
          throw new Error('Telegram network error');
        }
        return {
          channel: '@SamSpac',
          messageId: 999,
          receiptId: '00000000-0000-0000-0000-000000000000' as `${string}-${string}-${string}-${string}-${string}`,
        };
      });

      // Message 1: Should succeed
      const goodMsg = await createScheduledMessage({
        userId: testUserId,
        type: 'custom_message',
        content: 'Good message to Telegram',
        scheduledAt: now - 5000,
      });

      // Message 2: Should fail but not stop Message 1 or cause crash
      const failMsg = await createScheduledMessage({
        userId: testUserId,
        type: 'custom_message',
        content: 'FAIL_ME error message',
        scheduledAt: now - 4000,
      });

      const cycleResult = await runScheduledDeliveryCycle(now);

      expect(cycleResult.scheduledMessages.claimed).toBeGreaterThanOrEqual(2);
      expect(cycleResult.scheduledMessages.completed).toBeGreaterThanOrEqual(1);
      expect(cycleResult.scheduledMessages.retried).toBeGreaterThanOrEqual(1);

      // Verify goodMsg is marked completed
      const all = await listScheduledMessages(testUserId);
      const updatedGood = all.find(m => m.id === goodMsg.id);
      expect(updatedGood?.status).toBe('completed');
      expect(updatedGood?.telegramMessageIds).toContain(999);

      // Verify failMsg was rescheduled for retry
      const updatedFail = all.find(m => m.id === failMsg.id);
      expect(updatedFail?.status).toBe('scheduled');
      expect(updatedFail?.attemptCount).toBe(1);
      expect(updatedFail?.lastError).toContain('Telegram network error');

      // Clean up
      await deleteScheduledMessage(goodMsg.id, testUserId);
      await deleteScheduledMessage(failMsg.id, testUserId);
    });
  });

  describe('5. Duplicate Delivery & Concurrency Safeguards', () => {
    it('prevents overlapping cycle executions', async () => {
      const now = Date.now();
      // Run first cycle
      const p1 = runScheduledDeliveryCycle(now);
      // Run second cycle simultaneously
      const p2 = runScheduledDeliveryCycle(now);

      const [r1, r2] = await Promise.all([p1, p2]);

      // One should run normally, and one should detect overlapping and skip
      const skipped = r1.durationMs === 0 || r2.durationMs === 0;
      expect(skipped).toBe(true);
    });
  });

  describe('6. Individual Extracted Book Page Scheduling & Delivery', () => {
    it('schedules an individual extracted page via AI, claims it at due time, and dispatches to Telegram', async () => {
      process.env.TELEGRAM_BOT_TOKEN = 'test_bot_token_123';
      process.env.TELEGRAM_CHAT_ID = '@SamSpac';

      vi.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
        if (typeof url === 'string' && url.includes('api.telegram.org')) {
          return new Response(JSON.stringify({
            ok: true,
            result: {
              id: 123456,
              message_id: 12345,
              first_name: 'Moon Bot',
              username: 'SamISpace_bot',
              title: 'SamSpac Channel',
              type: 'channel',
              status: 'administrator',
              can_post_messages: true,
            },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      const { saveBook, saveBookPages, getBook, deleteBook } = await import('./books');
      const { replaceDraftAssignments, listBookAssignments } = await import('./bookAssignments');
      const { listBookPublishJobs } = await import('./bookScheduler');
      const { executeMoonBookIntent } = await import('./moonBookTools');

      const testUser = `user_ai_sched_${Date.now()}`;
      const testBookId = `book_ai_${Date.now()}`;

      try {

      const bookRecord = {
        id: testBookId,
        userId: testUser,
        title: 'Deep Work Ethiopia',
        author: 'Cal Newport',
        metadata: '',
        originalFilename: 'deepwork.pdf',
        storedFilename: `${testBookId}.pdf`,
        fileSize: 100,
        startPage: 1,
        endPage: 2,
        durationDays: 2,
        startDate: '2026-10-15',
        studyMinutes: 30,
        postingTime: '08:00',
        timezone: 'Africa/Addis_Ababa',
        currentPage: 1,
        status: 'ready' as const,
        extractionStatus: 'completed' as const,
        extractionMessage: 'Extracted successfully',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      await saveBook(bookRecord, new Uint8Array([1, 2, 3, 4]));
      await saveBookPages(bookRecord, [
        {
          bookId: testBookId,
          pdfPage: 1,
          text: 'This is the extracted content for page 1 of Deep Work.',
          method: 'native',
          confidence: 1,
          warnings: [],
          requiresReview: false,
          reviewedByUser: true,
          updatedAt: Date.now(),
        },
        {
          bookId: testBookId,
          pdfPage: 2,
          text: 'This is the extracted content for page 2 of Deep Work.',
          method: 'native',
          confidence: 1,
          warnings: [],
          requiresReview: false,
          reviewedByUser: true,
          updatedAt: Date.now(),
        },
      ]);

      await replaceDraftAssignments(testUser, testBookId, [
        {
          id: `asg_${testBookId}_1`,
          userId: testUser,
          bookId: testBookId,
          dayNumber: 1,
          scheduledDate: '2026-10-15',
          startPdfPage: 1,
          endPdfPage: 2,
          concepts: [{ title: 'Deep Work Rules', concept: 'Focus deeply', estimatedMinutes: 30 }],
          estimatedMinutes: 30,
          rationale: 'Core foundation',
          status: 'draft',
          postingTime: '08:00',
          updatedAt: Date.now(),
        },
      ]);

      // 1. AI command to schedule Day 1 at 14:00
      const aiResult = await executeMoonBookIntent(
        testUser,
        'set a time for Day 1 to be sent on telegram at 14:00',
        'openai/gpt-4o-mini'
      );

      expect(aiResult.handled).toBe(true);
      expect(aiResult.content).toContain('Scheduled Reading Delivery');
      expect(aiResult.content).toContain('14:00');
      expect(aiResult.content).toContain('ከሰዓት');

      // Verify the assignment and publishing job were created
      const jobs = await listBookPublishJobs(testUser);
      const targetJob = jobs.find(j => j.bookId === testBookId);
      expect(targetJob).toBeDefined();
      expect(targetJob?.status).toBe('scheduled');

      // 2. Run delivery cycle at scheduled time (14:00 EAT = 11:00 UTC)
      const deliveryResult = await runScheduledDeliveryCycle(targetJob!.scheduledAt);

      expect(deliveryResult.bookJobs.completed).toBeGreaterThanOrEqual(1);

      // Verify assignment marked completed and sent
      const updatedAssignments = await listBookAssignments(testUser, testBookId);
      const day1 = updatedAssignments.find(a => a.dayNumber === 1);
      expect(day1?.status).toBe('completed');
      expect(day1?.deliveryStatus).toBe('sent');

      // Verify book current page was advanced
      const updatedBook = await getBook(testUser, testBookId);
      expect(updatedBook?.currentPage).toBeGreaterThanOrEqual(3);
      } finally {
        await deleteBook(testUser, testBookId).catch(() => false);
      }
    });

    it('7. continues sending next day (Day 2) even if Day 1 delivery fails', async () => {
      const { saveBook, saveBookPages, getBook, deleteBook } = await import('./books');
      const { replaceDraftAssignments, listBookAssignments } = await import('./bookAssignments');
      const { upsertBookPublishJob, listBookPublishJobs } = await import('./bookScheduler');

      const failUser = `user_fail_test_${Date.now()}`;
      const failBookId = `book_fail_${Date.now()}`;

      try {
      await saveBook(
        {
          id: failBookId,
          userId: failUser,
          title: 'Resilience Test Book',
          author: 'Resilient Author',
          startPage: 1,
          endPage: 20,
          durationDays: 2,
          currentPage: 1,
          startDate: '2026-10-15',
          studyMinutes: 30,
          postingTime: '08:00',
          timezone: 'Africa/Addis_Ababa',
          status: 'ready',
          extractionStatus: 'completed',
          autoPublish: true,
          automationStatus: 'ready',
          storedFilename: `${failBookId}.pdf`,
          originalFilename: 'resilience.pdf',
          fileSize: 100,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as any,
        new Uint8Array([1, 2, 3, 4])
      );

      await saveBookPages(
        { id: failBookId, userId: failUser } as any,
        [
          { bookId: failBookId, pdfPage: 1, text: 'Day 1 page 1 text.', method: 'native', confidence: 1, warnings: [], requiresReview: false, reviewedByUser: false, updatedAt: 1 },
          { bookId: failBookId, pdfPage: 2, text: 'Day 1 page 2 text.', method: 'native', confidence: 1, warnings: [], requiresReview: false, reviewedByUser: false, updatedAt: 1 },
          { bookId: failBookId, pdfPage: 3, text: 'Day 2 page 3 text.', method: 'native', confidence: 1, warnings: [], requiresReview: false, reviewedByUser: false, updatedAt: 1 },
          { bookId: failBookId, pdfPage: 4, text: 'Day 2 page 4 text.', method: 'native', confidence: 1, warnings: [], requiresReview: false, reviewedByUser: false, updatedAt: 1 },
        ]
      );

      const day1ScheduledAt = zonedDateTimeToTimestamp('2026-10-15', '08:00', 'Africa/Addis_Ababa');
      const day2ScheduledAt = zonedDateTimeToTimestamp('2026-10-16', '08:00', 'Africa/Addis_Ababa');

      const assignments = await replaceDraftAssignments(failUser, failBookId, [
        {
          id: `asg-fail-1-${Date.now()}`,
          userId: failUser,
          bookId: failBookId,
          dayNumber: 1,
          startPdfPage: 1,
          endPdfPage: 2,
          scheduledDate: '2026-10-15',
          postingTime: '08:00',
          estimatedMinutes: 30,
          rationale: 'Day 1 core concepts',
          status: 'approved',
          deliveryStatus: 'scheduled',
          concepts: [{ title: 'Day 1 Concept', concept: 'Intro', estimatedMinutes: 15 }],
          studyNotes: {
            summary: 'Day 1 summary',
            keyConcepts: ['Day 1 Concept'],
            definitions: [],
            example: { kind: 'illustrative', situation: 'S', conceptInAction: 'C', lesson: 'L', sourceDisclosure: 'illustrative' },
            questions: [{ question: 'Q1?', answer: 'A1', pdfPages: [1] }, { question: 'Q2?', answer: 'A2', pdfPages: [2] }],
            notes: 'Notes 1',
            generatedByModel: 'test',
            generatedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
        {
          id: `asg-fail-2-${Date.now()}`,
          userId: failUser,
          bookId: failBookId,
          dayNumber: 2,
          startPdfPage: 3,
          endPdfPage: 4,
          scheduledDate: '2026-10-16',
          postingTime: '08:00',
          estimatedMinutes: 30,
          rationale: 'Day 2 core concepts',
          status: 'approved',
          deliveryStatus: 'scheduled',
          concepts: [{ title: 'Day 2 Concept', concept: 'Deepening', estimatedMinutes: 15 }],
          studyNotes: {
            summary: 'Day 2 summary',
            keyConcepts: ['Day 2 Concept'],
            definitions: [],
            example: { kind: 'illustrative', situation: 'S2', conceptInAction: 'C2', lesson: 'L2', sourceDisclosure: 'illustrative' },
            questions: [{ question: 'Q3?', answer: 'A3', pdfPages: [3] }, { question: 'Q4?', answer: 'A4', pdfPages: [4] }],
            notes: 'Notes 2',
            generatedByModel: 'test',
            generatedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
      ]);

      const testBook = (await getBook(failUser, failBookId))!;
      await upsertBookPublishJob(testBook, assignments[0]);
      await upsertBookPublishJob(testBook, assignments[1]);

      process.env.TELEGRAM_BOT_TOKEN = 'test_bot_token_resilience';
      process.env.TELEGRAM_CHANNEL_ID = '-1001234567890';
      let failNextSend = true;
      vi.spyOn(global, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.endsWith('/getMe')) {
          return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'moon_bot', first_name: 'Moon Bot' } }), { status: 200 });
        }
        if (u.endsWith('/getChat')) {
          return new Response(JSON.stringify({ ok: true, result: { id: -1001234567890, title: 'Channel', type: 'channel' } }), { status: 200 });
        }
        if (u.endsWith('/getChatMember')) {
          return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: true } }), { status: 200 });
        }
        if (u.endsWith('/sendDocument') || u.endsWith('/sendMessage')) {
          if (failNextSend) {
            return new Response(JSON.stringify({ ok: false, error_code: 500, description: 'Internal Server Error: Telegram simulated network error on Day 1' }), { status: 500 });
          }
          return new Response(JSON.stringify({ ok: true, result: { message_id: 99901 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
      });

      // Run delivery cycle for Day 1
      const cycle1 = await runScheduledDeliveryCycle(day1ScheduledAt);
      expect(cycle1.bookJobs.retried + cycle1.bookJobs.failed).toBeGreaterThanOrEqual(1);

      // Verify Day 1 is marked failed with retry metadata in assignment
      const assignmentsAfterDay1 = await listBookAssignments(failUser, failBookId);
      const day1Asg = assignmentsAfterDay1.find(a => a.dayNumber === 1);
      expect(day1Asg?.deliveryStatus).toBe('failed');
      expect(day1Asg?.deliveryState).toBe('failed');
      expect(day1Asg?.status).toBe('approved'); // not completed

      // Verify Day 1 job is failed in compatibility view
      const jobsAfterDay1 = await listBookPublishJobs(failUser);
      const day1Job = jobsAfterDay1.find(j => j.assignmentId === assignments[0].id);
      expect(day1Job?.status).toBe('failed');

      // 2. Now run delivery cycle on Day 2 (with Telegram succeeding)!
      // Day 2 must succeed and must NOT be blocked by Day 1's failure
      failNextSend = false;

      const cycle2 = await runScheduledDeliveryCycle(day2ScheduledAt);
      expect(cycle2.bookJobs.completed).toBeGreaterThanOrEqual(1);

      // Verify Day 2 was delivered successfully
      const assignmentsAfterDay2 = await listBookAssignments(failUser, failBookId);
      const day2Asg = assignmentsAfterDay2.find(a => a.dayNumber === 2);
      expect(day2Asg?.status).toBe('completed');
      expect(day2Asg?.deliveryStatus).toBe('sent');

      // Verify book current page was advanced to page 5
      const finalBook = await getBook(failUser, failBookId);
      expect(finalBook?.currentPage).toBeGreaterThanOrEqual(5);
      } finally {
        await deleteBook(failUser, failBookId).catch(() => false);
      }
    });
  });
});
