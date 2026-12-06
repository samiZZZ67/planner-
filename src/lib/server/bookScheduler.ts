import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './neon';
import { getDeliveryZonedTimestamp as zonedDateTimeToTimestamp } from '../date/bookDeliverySchedule';
import { normalizeTimeString } from '../date/ethiopianTime';
import type { BookAssignmentRecord, BookRecord, CanonicalLessonDeliveryStatus } from '../books/types';
import {
  claimLessonForSending,
  deriveCanonicalDeliveryState,
  ensureDeliveryQueueSchema,
  queryDueLessons,
  recoverStaleLessons,
} from './telegram/deliveryQueue';

export { zonedDateTimeToTimestamp };

export type PublishJobStatus = 'scheduled' | 'processing' | 'completed' | 'failed' | 'paused';
export interface BookPublishJob {
  id: string;
  userId: string;
  bookId: string;
  assignmentId: string;
  scheduledAt: number;
  timezone: string;
  status: PublishJobStatus;
  attemptCount: number;
  lastError: string;
  updatedAt: number;
}
interface AutomationSetting {
  userId: string;
  paused: boolean;
  updatedAt: number;
}

const DATA_DIR = process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
const ASSIGNMENTS_PATH = path.join(DATA_DIR, 'book-assignments.json');
const BOOKS_PATH = path.join(DATA_DIR, 'books.json');
const SETTINGS_PATH = path.join(DATA_DIR, 'book-publish-settings.json');

function readJson<T>(file: string, empty: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return empty;
  }
}

function writeJson<T>(file: string, data: T): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.copyFileSync(temp, file);
    try {
      fs.unlinkSync(temp);
    } catch {}
  }
}

function readAssignments(): BookAssignmentRecord[] {
  return readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
}

function readSettings(): AutomationSetting[] {
  return readJson<AutomationSetting[]>(SETTINGS_PATH, []);
}

function toLegacyJobStatus(
  state: CanonicalLessonDeliveryStatus,
  userPaused: boolean,
): PublishJobStatus {
  if (state === 'delivered') return 'completed';
  if (state === 'sending' || state === 'generating') return 'processing';
  if (state === 'failed') return 'failed';
  if (userPaused) return 'paused';
  return 'scheduled';
}

function assignmentToJob(assignment: BookAssignmentRecord, paused = false, timezone = 'Africa/Addis_Ababa'): BookPublishJob {
  const canonical = deriveCanonicalDeliveryState(assignment);
  const scheduledAt =
    assignment.scheduledDeliveryAt ??
    (() => {
      try {
        return zonedDateTimeToTimestamp(
          assignment.scheduledDate,
          normalizeTimeString(assignment.postingTime || '08:00'),
          timezone,
        );
      } catch {
        return assignment.updatedAt || Date.now();
      }
    })();

  return {
    id: assignment.id,
    userId: assignment.userId,
    bookId: assignment.bookId,
    assignmentId: assignment.id,
    scheduledAt,
    timezone,
    status: toLegacyJobStatus(canonical, paused),
    attemptCount: assignment.retryCount || 0,
    lastError: assignment.lastDeliveryError || '',
    updatedAt: assignment.updatedAt,
  };
}

export function makeBookPublishJob(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  scheduledDate = assignment.scheduledDate,
  postingTime = assignment.postingTime || book.postingTime,
): BookPublishJob {
  const effectiveTime = normalizeTimeString(postingTime || book.postingTime || '08:00');
  const timezone = book.timezone || 'Africa/Addis_Ababa';
  return {
    id: assignment.id,
    userId: book.userId,
    bookId: book.id,
    assignmentId: assignment.id,
    scheduledAt: zonedDateTimeToTimestamp(scheduledDate, effectiveTime, timezone),
    timezone,
    status: 'scheduled',
    attemptCount: assignment.retryCount || 0,
    lastError: assignment.lastDeliveryError || '',
    updatedAt: Date.now(),
  };
}

export async function upsertBookPublishJob(book: BookRecord, assignment: BookAssignmentRecord): Promise<BookPublishJob> {
  if (assignment.status !== 'approved') {
    throw new Error('Only approved assignments can be scheduled for publishing.');
  }
  const effectiveTime = normalizeTimeString(assignment.postingTime || book.postingTime || '08:00');
  const scheduledAt = zonedDateTimeToTimestamp(assignment.scheduledDate, effectiveTime, book.timezone || 'Africa/Addis_Ababa');
  const now = Date.now();
  const nextAssignment: BookAssignmentRecord = {
    ...assignment,
    postingTime: effectiveTime,
    scheduledDeliveryAt: scheduledAt,
    hasContent: true,
    deliveryState: 'ready',
    deliveryStatus: 'scheduled',
    deliveryUncertain: false,
    updatedAt: now,
  };

  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`
      INSERT INTO book_assignments (
        id, book_id, user_id, scheduled_date, start_pdf_page, end_pdf_page, status,
        scheduled_delivery_at, delivery_status, has_content, retry_count, next_retry_at,
        last_error, telegram_message_ids, delivered_at, delivery_uncertain, data, created_at, updated_at
      ) VALUES (
        ${nextAssignment.id}, ${book.id}, ${book.userId}, ${nextAssignment.scheduledDate},
        ${nextAssignment.startPdfPage}, ${nextAssignment.endPdfPage}, ${nextAssignment.status},
        ${scheduledAt}, 'ready', TRUE, ${nextAssignment.retryCount || 0}, NULL,
        ${nextAssignment.lastDeliveryError || null},
        ${JSON.stringify(nextAssignment.telegramMessageIds || [])}::jsonb,
        ${nextAssignment.deliveredAt ?? null}, FALSE,
        ${JSON.stringify(nextAssignment)}::jsonb, ${now}, ${now}
      )
      ON CONFLICT (id) DO UPDATE SET
        scheduled_delivery_at = EXCLUDED.scheduled_delivery_at,
        has_content = TRUE,
        delivery_status = CASE
          WHEN book_assignments.delivery_status IN ('delivered', 'sending', 'failed') THEN book_assignments.delivery_status
          ELSE 'ready'
        END,
        data = CASE
          WHEN book_assignments.delivery_status IN ('delivered', 'sending', 'failed') THEN book_assignments.data
          ELSE EXCLUDED.data
        END,
        updated_at = EXCLUDED.updated_at
    `;
  }

  const all = readAssignments();
  const idx = all.findIndex(item => item.userId === book.userId && item.id === assignment.id);
  if (idx < 0) {
    all.push(nextAssignment);
  } else {
    const curState = deriveCanonicalDeliveryState(all[idx]);
    if (!['delivered', 'sending', 'failed'].includes(curState)) {
      all[idx] = nextAssignment;
    }
  }
  writeJson(ASSIGNMENTS_PATH, all);
  return assignmentToJob(nextAssignment, await getPublishingPaused(book.userId), book.timezone);
}

export async function rescheduleBookPublishJob(
  userId: string,
  book: BookRecord,
  assignment: BookAssignmentRecord,
  date: string,
  time: string,
): Promise<BookPublishJob> {
  const normalizedTime = normalizeTimeString(time);
  const scheduledAt = zonedDateTimeToTimestamp(date, normalizedTime, book.timezone || 'Africa/Addis_Ababa');
  const now = Date.now();
  const curState = deriveCanonicalDeliveryState(assignment);
  if (assignment.status === 'completed' || curState === 'delivered') {
    throw new Error('Completed Telegram publishing cannot be rescheduled.');
  }

  const nextAssignment: BookAssignmentRecord = {
    ...assignment,
    scheduledDate: date,
    postingTime: normalizedTime,
    scheduledDeliveryAt: scheduledAt,
    deliveryState: 'ready',
    deliveryStatus: 'scheduled',
    nextRetryAt: null,
    deliveryUncertain: false,
    hasContent: true,
    updatedAt: now,
  };

  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      UPDATE book_assignments
      SET scheduled_date = ${date},
          scheduled_delivery_at = ${scheduledAt},
          delivery_status = CASE WHEN delivery_status = 'delivered' THEN delivery_status ELSE 'ready' END,
          next_retry_at = NULL,
          has_content = TRUE,
          delivery_uncertain = FALSE,
          data = CASE WHEN delivery_status = 'delivered' THEN data ELSE ${JSON.stringify(nextAssignment)}::jsonb END,
          updated_at = ${now}
      WHERE id = ${assignment.id} AND user_id = ${userId}
      RETURNING id, delivery_status
    `;
    if (rows[0]?.delivery_status === 'delivered') {
      throw new Error('Completed Telegram publishing cannot be rescheduled.');
    }
  }

  const all = readAssignments();
  const idx = all.findIndex(item => item.userId === userId && item.id === assignment.id);
  if (idx >= 0) {
    if (deriveCanonicalDeliveryState(all[idx]) === 'delivered') {
      throw new Error('Completed Telegram publishing cannot be rescheduled.');
    }
    all[idx] = nextAssignment;
  } else {
    all.push(nextAssignment);
  }
  writeJson(ASSIGNMENTS_PATH, all);
  return assignmentToJob(nextAssignment, await getPublishingPaused(userId), book.timezone);
}

export async function cancelBookPublishJob(userId: string, assignmentId: string): Promise<void> {
  const now = Date.now();
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`
      UPDATE book_assignments
      SET delivery_status = 'pending',
          next_retry_at = NULL,
          data = jsonb_set(jsonb_set(data, '{deliveryState}', '"pending"'::jsonb), '{deliveryStatus}', '"cancelled"'::jsonb),
          updated_at = ${now}
      WHERE id = ${assignmentId} AND user_id = ${userId} AND delivery_status <> 'delivered'
    `;
  }
  const all = readAssignments().map(item =>
    item.id === assignmentId && item.userId === userId && deriveCanonicalDeliveryState(item) !== 'delivered'
      ? { ...item, deliveryState: 'pending' as const, deliveryStatus: 'cancelled' as const, nextRetryAt: null, updatedAt: now }
      : item,
  );
  writeJson(ASSIGNMENTS_PATH, all);
}

export async function setPublishingPaused(userId: string, paused: boolean): Promise<AutomationSetting> {
  const setting: AutomationSetting = { userId, paused, updatedAt: Date.now() };
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`
      INSERT INTO book_publish_settings (user_id, paused, updated_at)
      VALUES (${userId}, ${paused}, ${setting.updatedAt})
      ON CONFLICT (user_id) DO UPDATE SET paused = EXCLUDED.paused, updated_at = EXCLUDED.updated_at
    `;
  }
  const settings = readSettings();
  const idx = settings.findIndex(item => item.userId === userId);
  if (idx < 0) settings.push(setting);
  else settings[idx] = setting;
  writeJson(SETTINGS_PATH, settings);
  return setting;
}

export async function getPublishingPaused(userId: string): Promise<boolean> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`SELECT paused FROM book_publish_settings WHERE user_id = ${userId} LIMIT 1`;
    return Boolean(rows[0]?.paused);
  }
  return Boolean(readSettings().find(item => item.userId === userId)?.paused);
}

export async function listBookPublishJobs(userId: string): Promise<BookPublishJob[]> {
  const paused = await getPublishingPaused(userId);
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT ba.*, COALESCE(b.data->>'timezone', 'Africa/Addis_Ababa') AS book_tz
      FROM book_assignments ba
      LEFT JOIN books b ON b.id = ba.book_id
      WHERE ba.user_id = ${userId}
        AND ba.status <> 'superseded'
        AND (ba.status IN ('approved', 'completed') OR ba.delivery_status IN ('ready', 'sending', 'delivered', 'failed'))
      ORDER BY COALESCE(ba.scheduled_delivery_at, ba.updated_at) DESC
      LIMIT 200
    `;
    return rows.map(r => {
      const row = r as Record<string, unknown>;
      const data = (row.data && typeof row.data === 'object' ? row.data : {}) as BookAssignmentRecord;
      const hydrated: BookAssignmentRecord = {
        ...data,
        deliveryState: (row.delivery_status as CanonicalLessonDeliveryStatus) || deriveCanonicalDeliveryState(data),
        scheduledDeliveryAt: row.scheduled_delivery_at != null ? Number(row.scheduled_delivery_at) : data.scheduledDeliveryAt ?? null,
        retryCount: row.retry_count != null ? Number(row.retry_count) : data.retryCount || 0,
        lastDeliveryError: typeof row.last_error === 'string' && row.last_error ? row.last_error : data.lastDeliveryError,
        updatedAt: Number(row.updated_at || data.updatedAt || Date.now()),
      };
      return assignmentToJob(hydrated, paused, String(row.book_tz || 'Africa/Addis_Ababa'));
    });
  }

  const bookTzById = new Map(
    readJson<BookRecord[]>(BOOKS_PATH, []).map(b => [b.id, b.timezone || 'Africa/Addis_Ababa']),
  );
  return readAssignments()
    .filter(item => item.userId === userId && item.status !== 'superseded')
    .filter(item => item.status === 'approved' || item.status === 'completed' || ['ready', 'sending', 'delivered', 'failed'].includes(deriveCanonicalDeliveryState(item)))
    .filter(item => item.deliveryStatus !== 'cancelled')
    .map(item => assignmentToJob(item, paused, bookTzById.get(item.bookId) || 'Africa/Addis_Ababa'))
    .sort((a, b) => b.scheduledAt - a.scheduledAt)
    .slice(0, 200);
}

export async function countStaleBookPublishJobs(now = Date.now()): Promise<number> {
  const staleBefore = now - 5 * 60 * 1000;
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT COUNT(*) AS count FROM book_assignments
      WHERE delivery_status IN ('sending', 'generating') AND updated_at < ${staleBefore}
    `;
    return Number(rows[0]?.count || 0);
  }
  return readAssignments().filter(item => {
    const state = deriveCanonicalDeliveryState(item);
    return (state === 'sending' || state === 'generating') && item.updatedAt < staleBefore;
  }).length;
}

export async function countFailedBookPublishJobs(): Promise<number> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT COUNT(*) AS count FROM book_assignments
      WHERE delivery_status = 'failed' AND status <> 'superseded'
    `;
    return Number(rows[0]?.count || 0);
  }
  return readAssignments().filter(item => item.status !== 'superseded' && deriveCanonicalDeliveryState(item) === 'failed').length;
}

export async function claimDueBookPublishJobs(now = Date.now(), limit = 20): Promise<BookPublishJob[]> {
  await recoverStaleLessons(now);
  const due = await queryDueLessons(now, limit);
  const claimed: BookPublishJob[] = [];
  for (const item of due) {
    const row = await claimLessonForSending(item.id, now);
    if (row) {
      claimed.push(assignmentToJob(row, false));
    }
  }
  return claimed;
}

export async function updateBookPublishJob(job: BookPublishJob): Promise<BookPublishJob> {
  const now = Date.now();
  const nextState: CanonicalLessonDeliveryStatus =
    job.status === 'completed'
      ? 'delivered'
      : job.status === 'processing'
        ? 'sending'
        : job.status === 'failed'
          ? 'failed'
          : 'ready';
  const legacyDeliveryStatus =
    nextState === 'delivered'
      ? 'sent'
      : nextState === 'sending'
        ? 'sending'
        : nextState === 'failed'
          ? 'failed'
          : 'scheduled';

  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`
      UPDATE book_assignments
      SET delivery_status = ${nextState},
          scheduled_delivery_at = ${job.scheduledAt},
          retry_count = ${job.attemptCount},
          last_error = ${job.lastError || null},
          data = jsonb_set(
            jsonb_set(
              jsonb_set(data, '{deliveryState}', to_jsonb(${nextState}::text)),
              '{deliveryStatus}', to_jsonb(${legacyDeliveryStatus}::text)
            ),
            '{lastDeliveryError}', to_jsonb(${job.lastError || ''}::text)
          ),
          updated_at = ${now}
      WHERE id = ${job.assignmentId} AND user_id = ${job.userId}
    `;
  }

  const all = readAssignments();
  const idx = all.findIndex(item => item.id === job.assignmentId && item.userId === job.userId);
  if (idx >= 0) {
    all[idx] = {
      ...all[idx],
      deliveryState: nextState,
      deliveryStatus: legacyDeliveryStatus,
      scheduledDeliveryAt: job.scheduledAt,
      retryCount: job.attemptCount,
      lastDeliveryError: job.lastError || undefined,
      updatedAt: now,
    };
    writeJson(ASSIGNMENTS_PATH, all);
  }
  return { ...job, updatedAt: now };
}

export async function deleteBookPublishJobs(userId: string, bookId: string): Promise<void> {
  // Assignments themselves are owned/deleted via deleteBookAssignments(userId, bookId);
  // keep as a safe no-op compatibility export so callers don't duplicate deletes.
  void userId;
  void bookId;
}
