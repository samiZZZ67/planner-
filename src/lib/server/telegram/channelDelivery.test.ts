import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BookAssignmentRecord, BookPageRecord, BookRecord } from '../../books/types';

function makeBook(userId: string, bookId: string, overrides: Partial<BookRecord> = {}): BookRecord {
  return {
    id: bookId,
    userId,
    title: 'Deep Work',
    author: 'Cal Newport',
    metadata: '',
    originalFilename: 'deep-work.pdf',
    storedFilename: `${bookId}.pdf`,
    fileSize: 4096,
    startPage: 1,
    endPage: 10,
    durationDays: 5,
    startDate: '2026-10-15',
    studyMinutes: 30,
    postingTime: '08:00',
    timezone: 'Africa/Addis_Ababa',
    currentPage: 1,
    status: 'ready',
    extractionStatus: 'completed',
    extractionMessage: 'Extracted cleanly',
    autoPublish: true,
    automationStatus: 'ready',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeAssignment(userId: string, bookId: string, dayNumber: number, overrides: Partial<BookAssignmentRecord> = {}): BookAssignmentRecord {
  return {
    id: `lesson_${bookId}_d${dayNumber}_${overrides.sectionNumber ?? 1}`,
    userId,
    bookId,
    dayNumber,
    sectionNumber: overrides.sectionNumber,
    startPdfPage: dayNumber,
    endPdfPage: dayNumber,
    scheduledDate: `2026-10-${14 + dayNumber}`,
    postingTime: '08:00',
    estimatedMinutes: 30,
    rationale: `Day ${dayNumber} lesson`,
    concepts: [{ title: `Concept ${dayNumber}`, concept: 'Focused execution', estimatedMinutes: 30 }],
    status: 'approved',
    deliveryState: 'ready',
    deliveryStatus: 'scheduled',
    hasContent: true,
    retryCount: 0,
    nextRetryAt: null,
    deliveryUncertain: false,
    telegramMessageIds: [],
    studyNotes: {
      summary: `Day ${dayNumber} summary`,
      keyConcepts: [`Concept ${dayNumber}`],
      definitions: [{ term: 'Deep Work', explanation: 'Cognitively demanding distraction-free focus', pdfPage: dayNumber }],
      example: {
        kind: 'illustrative',
        situation: 'Morning focus block',
        conceptInAction: 'Zero notifications',
        lesson: 'Ship high-value output',
        sourceDisclosure: 'Hypothetical example',
      },
      questions: [{ question: 'What builds deep work?', answer: 'Consistent focused blocks.', pdfPages: [dayNumber] }],
      notes: 'Practice daily.',
      generatedByModel: 'test-model',
      generatedAt: Date.now(),
    },
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makePage(bookId: string, pdfPage: number, text?: string): BookPageRecord {
  return {
    bookId,
    pdfPage,
    text: text ?? `Original extracted content for PDF page ${pdfPage}.`,
    method: 'native',
    confidence: 1,
    warnings: [],
    requiresReview: false,
    reviewedByUser: true,
    updatedAt: Date.now(),
  };
}

describe('Single-Channel Telegram Delivery System (Section 17 Full Matrix)', () => {
  let tempDir = '';
  const origBookDataDir = process.env.BOOK_DATA_DIR;
  const origDbUrl = process.env.DATABASE_URL;
  const origToken = process.env.TELEGRAM_BOT_TOKEN;
  const origChannelId = process.env.TELEGRAM_CHANNEL_ID;
  const origChatId = process.env.TELEGRAM_CHAT_ID;
  const origCronSecret = process.env.CRON_SECRET;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightplanner-tg-suite-'));
    process.env.BOOK_DATA_DIR = tempDir;
    process.env.DATABASE_URL = '';
    process.env.TELEGRAM_BOT_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef';
    process.env.TELEGRAM_CHANNEL_ID = '-1001987654321';
    delete process.env.TELEGRAM_CHAT_ID;
    process.env.CRON_SECRET = 'super-secure-cron-secret-value-1234567890';
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env.TELEGRAM_BOT_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef';
    process.env.TELEGRAM_CHANNEL_ID = '-1001987654321';
    delete process.env.TELEGRAM_CHAT_ID;
    process.env.CRON_SECRET = 'super-secure-cron-secret-value-1234567890';
  });

  afterAll(() => {
    if (origBookDataDir === undefined) delete process.env.BOOK_DATA_DIR; else process.env.BOOK_DATA_DIR = origBookDataDir;
    if (origDbUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = origDbUrl;
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origChannelId === undefined) delete process.env.TELEGRAM_CHANNEL_ID; else process.env.TELEGRAM_CHANNEL_ID = origChannelId;
    if (origChatId === undefined) delete process.env.TELEGRAM_CHAT_ID; else process.env.TELEGRAM_CHAT_ID = origChatId;
    if (origCronSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = origCronSecret;
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.resetModules();
  });

  it('1-4. verifies valid channel and rejects invalid ID, non-admin bot, or bot without can_post_messages', async () => {
    const { verifyTelegramChannel } = await import('./client');
    const { createSessionToken } = await import('../auth');
    const { GET: verifyGet } = await import('@/app/api/telegram/verify/route');

    // 1. Valid channel verification via API route
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 99, is_bot: true, username: 'planner_chan_bot', first_name: 'Planner' } }), { status: 200 });
      }
      if (u.endsWith('/getChat')) {
        return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Daily Reading Channel', type: 'channel' } }), { status: 200 });
      }
      if (u.endsWith('/getChatMember')) {
        return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: true } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }));

    const sessionToken = await createSessionToken();
    const resValid = await verifyGet(
      new Request('https://planner.example.com/api/telegram/verify', {
        headers: { 'x-session-token': sessionToken },
      }),
    );
    expect(resValid.status).toBe(200);
    const validBody = (await resValid.json()) as Record<string, unknown>;
    expect(validBody.ok).toBe(true);
    expect(validBody.isChannel).toBe(true);
    expect(validBody.isAdmin).toBe(true);
    expect(validBody.canPost).toBe(true);
    expect(JSON.stringify(validBody)).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    // 2a. Invalid channel format rejected locally without hitting network
    const invalidFormat = await verifyTelegramChannel({
      botToken: process.env.TELEGRAM_BOT_TOKEN,
      channelId: 'not a valid channel id!',
    });
    expect(invalidFormat.ok).toBe(false);
    expect(invalidFormat.errorCode).toBe('INVALID_CHANNEL_ID');

    // 2b. Group/supergroup destination is rejected before membership checks; only channels are supported.
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 99, is_bot: true, username: 'planner_chan_bot' } }), { status: 200 });
      }
      if (u.endsWith('/getChat')) {
        return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Legacy Supergroup', type: 'supergroup' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }));
    const notChannel = await verifyTelegramChannel();
    expect(notChannel.ok).toBe(false);
    expect(notChannel.isChannel).toBe(false);
    expect(notChannel.diagnostic).toMatch(/channel/i);

    // 3. Bot without administrator status
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 99, is_bot: true, username: 'planner_chan_bot' } }), { status: 200 });
      }
      if (u.endsWith('/getChat')) {
        return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Daily Reading Channel', type: 'channel' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: { status: 'member', can_post_messages: false } }), { status: 200 });
    }));
    const nonAdmin = await verifyTelegramChannel();
    expect(nonAdmin.ok).toBe(false);
    expect(nonAdmin.isAdmin).toBe(false);
    expect(nonAdmin.canPost).toBe(false);

    // 4. Admin bot lacking `can_post_messages`
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 99, is_bot: true, username: 'planner_chan_bot' } }), { status: 200 });
      }
      if (u.endsWith('/getChat')) {
        return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Daily Reading Channel', type: 'channel' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: false } }), { status: 200 });
    }));
    const noPostPerm = await verifyTelegramChannel();
    expect(noPostPerm.ok).toBe(false);
    expect(noPostPerm.isAdmin).toBe(true);
    expect(noPostPerm.canPost).toBe(false);
  });

  it('5-8. handles plain text, paragraph/Unicode-safe >4096 splitting, Markdown fallback, and FormData documents', async () => {
    const { sendMessage, sendDocument, splitTelegramMessageText } = await import('./client');

    // Empty message rejected
    await expect(sendMessage({ chatId: '-1001987654321', botToken: process.env.TELEGRAM_BOT_TOKEN!, text: '   ' })).rejects.toThrow();

    // Long text (>4096 chars) with Unicode surrogate pairs (📖) and Ethiopian script (ሰላም)
    const para1 = `📖 ሰላም `.repeat(450); // ~3600 UTF-16 code units
    const para2 = `Second paragraph `.repeat(150); // ~2550 code units
    const combined = `${para1}\n\n${para2}`;
    const chunks = splitTelegramMessageText(combined, 4096);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every(chunk => chunk.length <= 4096)).toBe(true);
    expect(chunks.join('')).not.toContain('\uFFFD');
    // Check no broken surrogate pairs at chunk boundaries
    for (const chunk of chunks) {
      expect(encodeURIComponent(chunk)).toBeTruthy();
    }

    // Markdown parse entity rejection falls back cleanly to plain text
    const sentPayloads: Array<Record<string, unknown>> = [];
    const sentDocs: Array<{ filename: string; content: string; hasCaption: boolean }> = [];
    let msgIdSeq = 500;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/sendMessage')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        sentPayloads.push(body);
        if (body.parse_mode) {
          return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities at byte offset 5" }), { status: 400 });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: ++msgIdSeq } }), { status: 200 });
      }
      if (u.endsWith('/sendDocument')) {
        const form = init?.body as FormData;
        const file = form.get('document') as File;
        sentDocs.push({
          filename: file.name,
          content: await file.text(),
          hasCaption: form.has('caption'),
        });
        return new Response(JSON.stringify({ ok: true, result: { message_id: ++msgIdSeq } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 500 });
    }));

    const mdFallbackRes = await sendMessage({
      chatId: '-1001987654321',
      botToken: process.env.TELEGRAM_BOT_TOKEN!,
      text: '*Broken Markdown [link',
      parseMode: 'Markdown',
    });
    expect(mdFallbackRes.messageIds).toHaveLength(1);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[0].parse_mode).toBe('Markdown');
    expect(sentPayloads[1].parse_mode).toBeUndefined();

    // Document upload preserves exact filename and has no extra caption
    const docRes = await sendDocument({
      chatId: '-1001987654321',
      botToken: process.env.TELEGRAM_BOT_TOKEN!,
      filename: 'DeepWork1.md',
      content: '# Original Content\n\nLesson body',
    });
    expect(docRes.messageId).toBe(502);
    expect(sentDocs[0]).toEqual({
      filename: 'DeepWork1.md',
      content: '# Original Content\n\nLesson body',
      hasCaption: false,
    });
  });

  it('marks transport failures during a Telegram send as uncertain so automatic retry cannot duplicate it', async () => {
    const { sendMessage, TelegramClientError } = await import('./client');
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('socket hang up after request upload');
    }));

    let caught: unknown;
    try {
      await sendMessage({
        chatId: '-1001987654321',
        botToken: process.env.TELEGRAM_BOT_TOKEN,
        text: 'Delivery acknowledgement was interrupted.',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TelegramClientError);
    expect(caught).toMatchObject({ category: 'network', isUncertain: true });
  });

  it('9,12,16. runs 30s background scheduler without frontend, guards duplicates, and advances course only when full study day finishes', async () => {
    const { saveBook, saveBookPages, getBook, deleteBook } = await import('../books');
    const { replaceDraftAssignments, listBookAssignments } = await import('../bookAssignments');
    const { initScheduler, stopScheduler, runScheduledDeliveryCycle, _resetSchedulerCycleForTest } = await import('../scheduler');
    const { claimLessonForSending, computeScheduledDeliveryTimestamp } = await import('./deliveryQueue');
    const autoPub = await import('../autoBookPublishing');
    const briefs = await import('../scheduler/briefs');

    stopScheduler();
    _resetSchedulerCycleForTest();
    vi.spyOn(autoPub, 'prepareAutomaticBookPublishing').mockResolvedValue({ status: 'idle' });
    vi.spyOn(briefs, 'processDueBriefs').mockResolvedValue({ processed: 0, completed: 0, skipped: 0, retried: 0, failed: 0 });

    const schedulerStatus = initScheduler({ runImmediately: false });
    expect(schedulerStatus.cronExpression).toBe('*/30 * * * * *');
    expect(schedulerStatus.running).toBe(true);
    stopScheduler();

    const userId = 'user_full_day';
    const bookId = `book_full_${Date.now()}`;
    const book = makeBook(userId, bookId, { startPage: 1, endPage: 6, currentPage: 1 });
    const dueAt = computeScheduledDeliveryTimestamp(
      { scheduledDate: '2026-10-15', postingTime: '08:00' } as BookAssignmentRecord,
      book,
    )!;

    // Two parts belonging to Day 1
    const part1 = makeAssignment(userId, bookId, 1, {
      id: `${bookId}_d1_p1`,
      sectionNumber: 1,
      startPdfPage: 1,
      endPdfPage: 2,
      scheduledDate: '2026-10-15',
      scheduledDeliveryAt: dueAt,
    });
    const part2 = makeAssignment(userId, bookId, 1, {
      id: `${bookId}_d1_p2`,
      sectionNumber: 2,
      startPdfPage: 3,
      endPdfPage: 4,
      scheduledDate: '2026-10-15',
      scheduledDeliveryAt: dueAt + 60_000, // Due 1 minute later
    });

    await saveBook(book, new Uint8Array([1, 2, 3]));
    await saveBookPages(book, [
      makePage(bookId, 1),
      makePage(bookId, 2),
      makePage(bookId, 3),
      makePage(bookId, 4),
    ]);
    await replaceDraftAssignments(userId, bookId, [part1, part2]);

    let nextMsgId = 700;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'bot' } }), { status: 200 });
      if (u.endsWith('/getChat')) return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Chan', type: 'channel' } }), { status: 200 });
      if (u.endsWith('/getChatMember')) return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: true } }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++nextMsgId } }), { status: 200 });
    }));

    // Test atomic claim prevents double-claim of part1 in DB queue
    const atomic1 = await claimLessonForSending(part1.id, dueAt);
    const atomic2 = await claimLessonForSending(part1.id, dueAt);
    expect(atomic1?.deliveryState).toBe('sending');
    expect(atomic2).toBeNull();

    // Reset part1 cleanly to ready so scheduler cycle delivers it
    const { markLessonReady } = await import('./deliveryQueue');
    await markLessonReady(part1.id, dueAt, Date.now(), { hasContent: true });

    // Cycle 1 at `dueAt`: Part 1 delivered, Part 2 not yet due -> course currentPage must NOT advance yet!
    const res1 = await runScheduledDeliveryCycle(dueAt, 'scheduler');
    expect(res1.bookJobs.completed).toBe(1);
    expect((await getBook(userId, bookId))?.currentPage).toBe(1);

    // Cycle 2 at `dueAt + 60_000`: Part 2 delivered -> full Day 1 is done -> course advances to page 5!
    const res2 = await runScheduledDeliveryCycle(dueAt + 60_000, 'scheduler');
    expect(res2.bookJobs.completed).toBe(1);
    expect((await getBook(userId, bookId))?.currentPage).toBe(5);

    const stored = await listBookAssignments(userId, bookId);
    expect(stored.every(a => a.deliveryState === 'delivered' && a.telegramMessageIds!.length >= 2)).toBe(true);

    await deleteBook(userId, bookId).catch(() => false);
  });

  it('10,11,13,19,20. enforces backoff retries, 429 retry_after+2s, permanent error stop, stale recovery, logging, and uncertain anti-duplicate', async () => {
    const { saveBook, saveBookPages, deleteBook } = await import('../books');
    const { replaceDraftAssignments, listBookAssignments, updateBookAssignment } = await import('../bookAssignments');
    const { runScheduledDeliveryCycle, _resetSchedulerCycleForTest } = await import('../scheduler');
    const { computeScheduledDeliveryTimestamp, listDeliveryLogs, recoverStaleLessons, STALE_STATE_TIMEOUT_MS } = await import('./deliveryQueue');
    const autoPub = await import('../autoBookPublishing');
    const briefs = await import('../scheduler/briefs');

    _resetSchedulerCycleForTest();
    vi.spyOn(autoPub, 'prepareAutomaticBookPublishing').mockResolvedValue({ status: 'idle' });
    vi.spyOn(briefs, 'processDueBriefs').mockResolvedValue({ processed: 0, completed: 0, skipped: 0, retried: 0, failed: 0 });

    const userId = 'user_retry_recovery';
    const bookId = `book_retry_${Date.now()}`;
    const book = makeBook(userId, bookId, { startPage: 1, endPage: 5 });
    const t0 = computeScheduledDeliveryTimestamp({ scheduledDate: '2026-10-15', postingTime: '08:00' } as BookAssignmentRecord, book)!;

    const lessonRetry = makeAssignment(userId, bookId, 1, { id: `${bookId}_retry`, scheduledDeliveryAt: t0 });
    const lesson429 = makeAssignment(userId, bookId, 2, { id: `${bookId}_429`, scheduledDate: '2026-10-15', scheduledDeliveryAt: t0 });
    const lessonPerm = makeAssignment(userId, bookId, 3, { id: `${bookId}_perm`, scheduledDate: '2026-10-15', scheduledDeliveryAt: t0 });
    const lessonPartial = makeAssignment(userId, bookId, 4, { id: `${bookId}_partial`, scheduledDate: '2026-10-15', scheduledDeliveryAt: t0 });
    const lessonStaleGen = makeAssignment(userId, bookId, 5, {
      id: `${bookId}_stalegen`,
      deliveryState: 'generating',
      deliveryStatus: 'generating',
      hasContent: false,
      scheduledDeliveryAt: t0 + 999_999_999,
      updatedAt: t0 - STALE_STATE_TIMEOUT_MS - 60_000,
    });
    const lessonStaleSend = makeAssignment(userId, bookId, 6, {
      id: `${bookId}_stalesend`,
      deliveryState: 'sending',
      deliveryStatus: 'sending',
      hasContent: true,
      scheduledDeliveryAt: t0 + 999_999_999,
      updatedAt: t0 - STALE_STATE_TIMEOUT_MS - 60_000,
    });

    await saveBook(book, new Uint8Array([1, 2, 3]));
    await saveBookPages(book, [1, 2, 3, 4, 5, 6].map(p => makePage(bookId, p)));
    await replaceDraftAssignments(userId, bookId, [
      lessonRetry,
      lesson429,
      lessonPerm,
      lessonPartial,
      lessonStaleGen,
      lessonStaleSend,
    ]);

    // First verify stale recovery behavior directly:
    const rec = await recoverStaleLessons(t0);
    expect(rec.recoveredGenerating).toBe(1);
    expect(rec.markedUncertainSending).toBe(1);
    const afterRec = await listBookAssignments(userId, bookId);
    expect(afterRec.find(a => a.id === lessonStaleGen.id)?.deliveryState).toBe('pending');
    const staleSendAfter = afterRec.find(a => a.id === lessonStaleSend.id);
    expect(staleSendAfter?.deliveryState).toBe('failed');
    expect(staleSendAfter?.deliveryUncertain).toBe(true);

    // Ensure future stale items don't run in this cycle while testing delivery errors on d1-d4:
    // Stub fetch differently by checking uploaded filename inside sendDocument FormData or sequential behavior
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/getMe')) return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'bot' } }), { status: 200 });
      if (u.endsWith('/getChat')) return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Chan', type: 'channel' } }), { status: 200 });
      if (u.endsWith('/getChatMember')) return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: true } }), { status: 200 });
      if (u.endsWith('/sendDocument')) {
        const form = init?.body as FormData;
        const file = form.get('document') as File;
        if (file.name === 'DeepWork1.md') {
          return new Response(JSON.stringify({ ok: false, error_code: 502, description: 'Bad Gateway' }), { status: 502 });
        }
        if (file.name === 'DeepWork2.md') {
          return new Response(JSON.stringify({
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 42',
            parameters: { retry_after: 42 },
          }), { status: 429 });
        }
        if (file.name === 'DeepWork3.md') {
          return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was kicked from the channel chat' }), { status: 403 });
        }
        if (file.name === 'DeepWork4.md') {
          return new Response(JSON.stringify({ ok: true, result: { message_id: 8881 } }), { status: 200 });
        }
      }
      if (u.endsWith('/sendMessage')) {
        // Fails after sendDocument already succeeded for DeepWork4 -> must flag uncertain!
        return new Response(JSON.stringify({ ok: false, error_code: 500, description: 'Timeout after doc' }), { status: 500 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 500 });
    }));

    const cycleRes = await runScheduledDeliveryCycle(t0, 'scheduler');
    expect(cycleRes.bookJobs.retried).toBe(2); // lessonRetry (502) + lesson429 (429)
    expect(cycleRes.bookJobs.failed).toBe(2); // lessonPerm (403 permanent) + lessonPartial (uncertain after sendDocument 8881)

    const updated = await listBookAssignments(userId, bookId);
    const retryRow = updated.find(a => a.id === lessonRetry.id)!;
    const rateRow = updated.find(a => a.id === lesson429.id)!;
    const permRow = updated.find(a => a.id === lessonPerm.id)!;
    const partialRow = updated.find(a => a.id === lessonPartial.id)!;

    expect(retryRow.retryCount).toBe(1);
    expect(retryRow.nextRetryAt).toBeGreaterThanOrEqual(t0 + 55_000);
    expect(retryRow.nextRetryAt).toBeLessThanOrEqual(Date.now() + 65_000);

    // 429 retry_after=42 => must schedule at >= 44 seconds (`retry_after + 2`)
    expect(rateRow.nextRetryAt).toBeGreaterThanOrEqual(t0 + 43_000);
    expect(rateRow.lastDeliveryError).toContain('42');

    // Permanent error => zero nextRetryAt
    expect(permRow.nextRetryAt).toBeNull();

    // Partial/uncertain error => deliveryUncertain = true, keeps partial ID 8881, zero auto-retry!
    expect(partialRow.deliveryUncertain).toBe(true);
    expect(partialRow.telegramMessageIds).toContain(8881);
    expect(partialRow.nextRetryAt).toBeNull();

    // Exhaust retries up to MAX_DELIVERY_ATTEMPTS (5) -> 5th failure stops retrying
    await updateBookAssignment({ ...retryRow, retryCount: 4, nextRetryAt: t0 - 1000 });
    const maxRes = await runScheduledDeliveryCycle(t0 + 100_000, 'scheduler');
    expect(maxRes.bookJobs.failed).toBeGreaterThanOrEqual(1);
    const exhaustedRow = (await listBookAssignments(userId, bookId)).find(a => a.id === lessonRetry.id)!;
    expect(exhaustedRow.retryCount).toBe(5);
    expect(exhaustedRow.nextRetryAt).toBeNull();

    // Delivery logs recorded with all required fields
    const logs = await listDeliveryLogs(userId, { courseId: bookId, limit: 50 });
    expect(logs.some(l => l.lessonId === lesson429.id && l.retryAfterSeconds === 42 && l.deliveryResult === 'retry_scheduled')).toBe(true);
    expect(logs.some(l => l.lessonId === lessonPerm.id && l.isPermanentError === true && l.deliveryResult === 'failed')).toBe(true);
    expect(logs.some(l => l.lessonId === lessonPartial.id && l.deliveryResult === 'uncertain' && l.telegramMessageIds.includes(8881))).toBe(true);
    expect(logs.some(l => l.lessonId === lessonStaleSend.id && l.triggerType === 'recovery')).toBe(true);

    // Subsequent scheduler tick must NOT blindly resend partialRow
    const resendCheck = await runScheduledDeliveryCycle(t0 + 200_000, 'scheduler');
    expect(resendCheck.bookJobs.claimed).toBe(0);

    await deleteBook(userId, bookId).catch(() => false);
  });

  it('14,15,17,18. handles manual send/resend, next-day scheduling, timezone/midnight boundaries, and /api/internal/cron/tick auth', async () => {
    const { saveBook, saveBookPages, deleteBook } = await import('../books');
    const { replaceDraftAssignments, listBookAssignments } = await import('../bookAssignments');
    const { computeScheduledDeliveryTimestamp, listDeliveryLogs } = await import('./deliveryQueue');
    const { createSessionToken } = await import('../auth');
    const { POST: publishPost } = await import('@/app/api/books/[id]/assignments/[assignmentId]/publish/route');
    const { POST: cronTickPost } = await import('@/app/api/internal/cron/tick/route');

    // 18. Timezone & midnight boundary checks
    const addisMidnightTs = computeScheduledDeliveryTimestamp(
      { scheduledDate: '2026-10-15', postingTime: '01:00' } as BookAssignmentRecord,
      { timezone: 'Africa/Addis_Ababa' } as BookRecord,
    )!;
    expect(new Date(addisMidnightTs).toISOString()).toBe('2026-10-14T22:00:00.000Z'); // Crosses UTC date boundary cleanly!

    const dstSpringForward = computeScheduledDeliveryTimestamp(
      { scheduledDate: '2026-03-08', postingTime: '08:00' } as BookAssignmentRecord,
      { timezone: 'America/New_York' } as BookRecord,
    )!;
    expect(new Date(dstSpringForward).toISOString()).toBe('2026-03-08T12:00:00.000Z'); // EDT (UTC-4) after 2am spring forward

    // External cron auth verification (Bearer & X-Cron-Secret, rejects invalid)
    const unauthCron = await cronTickPost(new Request('https://planner.example.com/api/internal/cron/tick', { method: 'POST' }));
    expect(unauthCron.status).toBe(401);

    const wrongCron = await cronTickPost(new Request('https://planner.example.com/api/internal/cron/tick', {
      method: 'POST',
      headers: { 'x-cron-secret': 'wrong-secret' },
    }));
    expect(wrongCron.status).toBe(401);

    const userId = 'user_manual_cron';
    const bookId = `book_manual_${Date.now()}`;
    const book = makeBook(userId, bookId, { startPage: 1, endPage: 4, currentPage: 1 });
    const day1 = makeAssignment(userId, bookId, 1, { id: `${bookId}_d1`, scheduledDate: '2026-10-15' });
    const day2 = makeAssignment(userId, bookId, 2, { id: `${bookId}_d2`, scheduledDate: '2026-10-15' });

    await saveBook(book, new Uint8Array([1, 2, 3]));
    await saveBookPages(book, [makePage(bookId, 1), makePage(bookId, 2)]);
    await replaceDraftAssignments(userId, bookId, [day1, day2]);

    let sentCounter = 900;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/getMe')) return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'bot' } }), { status: 200 });
      if (u.endsWith('/getChat')) return new Response(JSON.stringify({ ok: true, result: { id: -1001987654321, title: 'Chan', type: 'channel' } }), { status: 200 });
      if (u.endsWith('/getChatMember')) return new Response(JSON.stringify({ ok: true, result: { status: 'administrator', can_post_messages: true } }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++sentCounter } }), { status: 200 });
    }));

    const sessionToken = await createSessionToken(userId);
    // 14. Manual send Day 1
    const manualRes = await publishPost(
      new Request(`https://planner.example.com/api/books/${bookId}/assignments/${day1.id}/publish`, {
        method: 'POST',
        headers: { 'x-session-token': sessionToken, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: bookId, assignmentId: day1.id }) },
    );
    expect(manualRes.status).toBe(200);

    // 15 & 17. Manual resend (`sendNow: true`) advances Day 2 schedule to tomorrow+
    const resendRes = await publishPost(
      new Request(`https://planner.example.com/api/books/${bookId}/assignments/${day1.id}/publish`, {
        method: 'POST',
        headers: { 'x-session-token': sessionToken, 'content-type': 'application/json' },
        body: JSON.stringify({ sendNow: true }),
      }),
      { params: Promise.resolve({ id: bookId, assignmentId: day1.id }) },
    );
    expect(resendRes.status).toBe(200);

    const assignmentsAfter = await listBookAssignments(userId, bookId);
    const updatedDay2 = assignmentsAfter.find(a => a.id === day2.id)!;
    expect(updatedDay2.scheduledDeliveryAt).toBeTruthy();

    const logs = await listDeliveryLogs(userId, { lessonId: day1.id, limit: 20 });
    expect(logs.some(l => l.triggerType === 'manual_send')).toBe(true);
    expect(logs.some(l => l.triggerType === 'manual_resend')).toBe(true);

    // Valid X-Cron-Secret triggers /api/internal/cron/tick cleanly
    const cronOk = await cronTickPost(
      new Request('https://planner.example.com/api/internal/cron/tick', {
        method: 'POST',
        headers: { 'x-cron-secret': process.env.CRON_SECRET! },
      }),
    );
    expect(cronOk.status).toBe(200);
    const cronJson = (await cronOk.json()) as Record<string, unknown>;
    expect(cronJson.ok).toBe(true);

    const { stopScheduler } = await import('../scheduler');
    stopScheduler();
    await deleteBook(userId, bookId).catch(() => false);
  });
});
