import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb, getDbPool } from '../neon';
import { getDeliveryZonedTimestamp } from '../../date/bookDeliverySchedule';
import { normalizeTimeString } from '../../date/ethiopianTime';
import type { BookAssignmentRecord, BookRecord, CanonicalLessonDeliveryStatus } from '../../books/types';

export const TELEGRAM_SCHEDULER_ADVISORY_LOCK_ID = 913741629;
export const SCHEDULER_LOCK_KEY = 'telegram_channel_scheduler';
export const STALE_STATE_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_DELIVERY_ATTEMPTS = 5;
export const RETRY_BACKOFF_SECONDS = [60, 300, 900, 1800, 3600] as const;

export type DeliveryTriggerType =
  | 'startup'
  | 'scheduler'
  | 'external_cron'
  | 'manual_send'
  | 'manual_resend'
  | 'retry'
  | 'recovery'
  | 'brief'
  | 'direct_send';

export type DeliveryLogResult =
  | 'delivered'
  | 'failed'
  | 'retry_scheduled'
  | 'uncertain'
  | 'recovered'
  | 'skipped';

export interface TelegramDeliveryLogEntry {
  id: string;
  userId: string;
  courseId: string | null;
  lessonId: string | null;
  triggerType: DeliveryTriggerType;
  attemptNumber: number;
  deliveryResult: DeliveryLogResult;
  telegramMessageIds: number[];
  errorCode: string | null;
  errorDetails: string | null;
  isPermanentError: boolean;
  retryAfterSeconds: number | null;
  durationMs: number;
  createdAt: number;
}

export interface DueQueueLessonItem {
  assignment: BookAssignmentRecord;
  scheduledDeliveryAt: number;
  deliveryState: CanonicalLessonDeliveryStatus;
  hasContent: boolean;
  retryCount: number;
  nextRetryAt: number | null;
  deliveryUncertain: boolean;
}

export interface StaleRecoverySummary {
  recoveredGenerating: number;
  markedUncertainSending: number;
}

export interface DeliveryQueueDiagnostics {
  lastTickAt: number | null;
  lastSuccessfulTickAt: number | null;
  lastTickDurationMs: number | null;
  lastSchedulerError: string | null;
  lockHeld: boolean;
  lastDeliveryAttempt: TelegramDeliveryLogEntry | null;
  pendingCount: number;
  generatingCount: number;
  readyCount: number;
  sendingCount: number;
  deliveredCount: number;
  failedCount: number;
  uncertainCount: number;
  nextScheduledAt: number | null;
}

const DATA_DIR = process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
const ASSIGNMENTS_PATH = path.join(DATA_DIR, 'book-assignments.json');
const BOOKS_PATH = path.join(DATA_DIR, 'books.json');
const PAUSED_SETTINGS_PATH = path.join(DATA_DIR, 'book-publish-settings.json');
const LOGS_PATH = path.join(DATA_DIR, 'telegram-delivery-logs.json');
const LEGACY_JOBS_PATH = path.join(DATA_DIR, 'book-publish-jobs.json');
const LEGACY_DELIVERIES_PATH = path.join(DATA_DIR, 'telegram-deliveries.json');

let queueSchemaPromise: Promise<void> | null = null;
let localMigrated = false;

function readJson<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(filePath: string, data: T): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
  }
}

export function deriveCanonicalDeliveryState(assignment: Partial<BookAssignmentRecord>): CanonicalLessonDeliveryStatus {
  if (assignment.status === 'completed' || assignment.deliveryStatus === 'sent' || assignment.deliveryStatus === 'delivered') {
    return 'delivered';
  }
  if (assignment.deliveryState) {
    return assignment.deliveryState;
  }
  if (assignment.deliveryStatus === 'sending') return 'sending';
  if (assignment.deliveryStatus === 'generating') return 'generating';
  if (assignment.deliveryStatus === 'failed') return 'failed';
  if (assignment.deliveryStatus === 'ready' || assignment.deliveryStatus === 'scheduled') return 'ready';
  if (assignment.status === 'approved') return 'ready';
  return 'pending';
}

export function computeScheduledDeliveryTimestamp(
  assignment: Pick<BookAssignmentRecord, 'scheduledDate' | 'postingTime' | 'scheduledDeliveryAt'>,
  book?: Pick<BookRecord, 'postingTime' | 'timezone'> | null,
): number | null {
  if (typeof assignment.scheduledDeliveryAt === 'number' && Number.isFinite(assignment.scheduledDeliveryAt) && assignment.scheduledDeliveryAt > 0) {
    return assignment.scheduledDeliveryAt;
  }
  if (!assignment.scheduledDate) return null;
  try {
    const effectiveTime = normalizeTimeString(assignment.postingTime || book?.postingTime || '08:00');
    const tz = book?.timezone || 'Africa/Addis_Ababa';
    return getDeliveryZonedTimestamp(assignment.scheduledDate, effectiveTime, tz);
  } catch {
    return null;
  }
}

export function computeNextRetryDelayMs(attemptNumber: number, retryAfterSeconds?: number | null): number {
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return (Math.ceil(retryAfterSeconds) + 2) * 1000;
  }
  const index = Math.max(0, Math.min(RETRY_BACKOFF_SECONDS.length - 1, attemptNumber - 1));
  return RETRY_BACKOFF_SECONDS[index] * 1000;
}

export function normalizeAssignmentForStorage(
  assignment: BookAssignmentRecord,
  book?: Pick<BookRecord, 'postingTime' | 'timezone'> | null,
): BookAssignmentRecord {
  const canonical = deriveCanonicalDeliveryState(assignment);
  const scheduledDeliveryAt = computeScheduledDeliveryTimestamp(assignment, book);
  const hasContent =
    typeof assignment.hasContent === 'boolean'
      ? assignment.hasContent
      : Boolean(assignment.studyNotes?.summary || assignment.learningPackage?.summary || assignment.startPdfPage >= 1);

  return {
    ...assignment,
    deliveryState: canonical,
    scheduledDeliveryAt,
    hasContent,
    retryCount: Number.isFinite(assignment.retryCount) ? Number(assignment.retryCount) : 0,
    nextRetryAt: assignment.nextRetryAt ?? null,
    telegramMessageIds: Array.isArray(assignment.telegramMessageIds) ? assignment.telegramMessageIds : [],
    deliveryUncertain: Boolean(assignment.deliveryUncertain),
  };
}

function hydrateAssignmentFromRow(row: Record<string, unknown>): BookAssignmentRecord {
  const data = (row.data && typeof row.data === 'object' ? row.data : {}) as BookAssignmentRecord;
  const colStatus = typeof row.delivery_status === 'string' ? (row.delivery_status as CanonicalLessonDeliveryStatus) : undefined;
  const messageIds = Array.isArray(row.telegram_message_ids)
    ? row.telegram_message_ids.map(Number).filter(Number.isFinite)
    : Array.isArray(data.telegramMessageIds)
      ? data.telegramMessageIds
      : [];

  return {
    ...data,
    id: String(row.id || data.id),
    bookId: String(row.book_id || data.bookId),
    userId: String(row.user_id || data.userId),
    status: (typeof row.status === 'string' ? row.status : data.status) as BookAssignmentRecord['status'],
    scheduledDeliveryAt: row.scheduled_delivery_at != null ? Number(row.scheduled_delivery_at) : data.scheduledDeliveryAt ?? null,
    deliveryState: colStatus || deriveCanonicalDeliveryState(data),
    hasContent: row.has_content !== undefined ? Boolean(row.has_content) : Boolean(data.hasContent),
    retryCount: row.retry_count !== undefined ? Number(row.retry_count) : Number(data.retryCount || 0),
    nextRetryAt: row.next_retry_at != null ? Number(row.next_retry_at) : data.nextRetryAt ?? null,
    lastDeliveryError: typeof row.last_error === 'string' && row.last_error ? row.last_error : data.lastDeliveryError,
    telegramMessageIds: messageIds,
    deliveredAt: row.delivered_at != null ? Number(row.delivered_at) : data.deliveredAt,
    deliveryUncertain: row.delivery_uncertain !== undefined ? Boolean(row.delivery_uncertain) : Boolean(data.deliveryUncertain),
    updatedAt: row.updated_at !== undefined ? Number(row.updated_at) : Number(data.updatedAt || Date.now()),
  };
}

/**
 * Safe, idempotent migration ensuring book_assignments, telegram_delivery_logs,
 * and scheduler_locks exist and preserving legacy delivery records.
 */
export async function ensureDeliveryQueueSchema(sql: NonNullable<ReturnType<typeof getDb>>): Promise<void> {
  if (!queueSchemaPromise) {
    queueSchemaPromise = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS book_assignments (
        id VARCHAR(64) PRIMARY KEY,
        book_id VARCHAR(64) NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        user_id VARCHAR(64) NOT NULL,
        scheduled_date DATE NOT NULL,
        start_pdf_page INTEGER NOT NULL,
        end_pdf_page INTEGER NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'draft',
        scheduled_delivery_at BIGINT,
        delivery_status VARCHAR(24) NOT NULL DEFAULT 'pending',
        has_content BOOLEAN NOT NULL DEFAULT FALSE,
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at BIGINT,
        last_error TEXT,
        telegram_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        delivered_at BIGINT,
        delivery_uncertain BOOLEAN NOT NULL DEFAULT FALSE,
        data JSONB NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS scheduled_delivery_at BIGINT`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(24) NOT NULL DEFAULT 'pending'`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS has_content BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS next_retry_at BIGINT`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS last_error TEXT`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS telegram_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivered_at BIGINT`;
      await sql`ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivery_uncertain BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`CREATE INDEX IF NOT EXISTS idx_book_assignments_owner_date ON book_assignments(user_id, book_id, scheduled_date)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_book_assignments_delivery_queue ON book_assignments(delivery_status, scheduled_delivery_at)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_book_assignments_retry_queue ON book_assignments(delivery_status, next_retry_at)`;

      await sql`CREATE TABLE IF NOT EXISTS book_publish_settings (
        user_id VARCHAR(64) PRIMARY KEY,
        paused BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at BIGINT NOT NULL
      )`;

      await sql`CREATE TABLE IF NOT EXISTS telegram_delivery_logs (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        course_id VARCHAR(64),
        lesson_id VARCHAR(64),
        trigger_type VARCHAR(32) NOT NULL,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        delivery_result VARCHAR(24) NOT NULL,
        telegram_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        error_code VARCHAR(64),
        error_details TEXT,
        is_permanent_error BOOLEAN NOT NULL DEFAULT FALSE,
        retry_after_seconds INTEGER,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at BIGINT NOT NULL
      )`;
      await sql`CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_created ON telegram_delivery_logs(created_at DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_lesson ON telegram_delivery_logs(lesson_id, created_at DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_course ON telegram_delivery_logs(course_id, created_at DESC)`;

      await sql`CREATE TABLE IF NOT EXISTS scheduler_locks (
        lock_key VARCHAR(64) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL,
        acquired_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL,
        last_tick_at BIGINT,
        last_successful_tick_at BIGINT,
        last_tick_duration_ms INTEGER,
        last_error TEXT
      )`;
      await sql`ALTER TABLE scheduler_locks ADD COLUMN IF NOT EXISTS last_successful_tick_at BIGINT`;

      // Non-destructive backfill of legacy book_assignments rows into canonical queue columns
      await sql`UPDATE book_assignments SET
        delivery_status = CASE
          WHEN status = 'completed' OR data->>'deliveryStatus' IN ('sent', 'delivered') THEN 'delivered'
          WHEN data->>'deliveryStatus' = 'sending' THEN 'sending'
          WHEN data->>'deliveryStatus' = 'generating' THEN 'generating'
          WHEN data->>'deliveryStatus' = 'failed' THEN 'failed'
          WHEN status = 'approved' OR data->>'deliveryStatus' IN ('ready', 'scheduled') THEN 'ready'
          ELSE 'pending'
        END,
        has_content = has_content OR
          (data->'studyNotes'->>'summary') IS NOT NULL OR status IN ('approved', 'completed'),
        delivered_at = COALESCE(
          delivered_at,
          NULLIF(data->>'deliveredAt', '')::bigint
        ),
        last_error = COALESCE(
          last_error,
          NULLIF(data->>'lastDeliveryError', '')
        )
        WHERE delivery_status = 'pending' OR has_content = FALSE`;

      // One-time migration of the former book job and Telegram delivery state
      // machines. The advisory lock makes startup migration safe across replicas;
      // both imports and their table drops commit as one PostgreSQL statement.
      await sql`
        DO $channel_queue_migration$
        DECLARE migration_now BIGINT := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;
        BEGIN
          PERFORM pg_advisory_xact_lock(913741630);

          IF to_regclass('public.book_publish_jobs') IS NOT NULL THEN
            UPDATE book_assignments AS ba SET
              status = CASE WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN 'completed' ELSE ba.status END,
              scheduled_delivery_at = COALESCE(ba.scheduled_delivery_at, bpj.scheduled_at),
              delivery_status = CASE
                WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN 'delivered'
                WHEN bpj.status IN ('processing', 'failed') THEN 'failed'
                ELSE ba.delivery_status
              END,
              delivery_uncertain = CASE
                WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN FALSE
                ELSE ba.delivery_uncertain OR bpj.status = 'processing'
              END,
              next_retry_at = CASE
                WHEN ba.delivery_status = 'delivered' OR bpj.status IN ('completed', 'processing', 'failed') THEN NULL
                ELSE ba.next_retry_at
              END,
              retry_count = GREATEST(ba.retry_count, COALESCE(NULLIF(bpj.data->>'attemptCount', '')::integer, 0)),
              last_error = CASE
                WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN NULL
                ELSE COALESCE(ba.last_error, NULLIF(bpj.data->>'lastError', ''),
                  CASE WHEN bpj.status = 'processing' THEN 'Legacy delivery was interrupted; verify Telegram before retrying.' ELSE NULL END)
              END,
              delivered_at = COALESCE(ba.delivered_at, CASE WHEN bpj.status = 'completed' THEN bpj.updated_at ELSE NULL END),
              data = ba.data || jsonb_build_object(
                'status', CASE WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN 'completed' ELSE ba.data->>'status' END,
                'scheduledDeliveryAt', COALESCE(ba.scheduled_delivery_at, bpj.scheduled_at),
                'deliveryState', CASE WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN 'delivered' WHEN bpj.status IN ('processing', 'failed') THEN 'failed' ELSE ba.data->>'deliveryState' END,
                'deliveryStatus', CASE WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN 'delivered' WHEN bpj.status IN ('processing', 'failed') THEN 'failed' ELSE ba.data->>'deliveryStatus' END,
                'deliveryUncertain', CASE
                  WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN FALSE
                  ELSE ba.delivery_uncertain OR bpj.status = 'processing'
                END,
                'retryCount', GREATEST(ba.retry_count, COALESCE(NULLIF(bpj.data->>'attemptCount', '')::integer, 0)),
                'nextRetryAt', CASE
                  WHEN ba.delivery_status = 'delivered' OR bpj.status IN ('completed', 'processing', 'failed') THEN NULL
                  ELSE ba.next_retry_at
                END,
                'deliveredAt', CASE WHEN bpj.status = 'completed' THEN bpj.updated_at ELSE ba.delivered_at END,
                'lastDeliveryError', CASE
                  WHEN ba.delivery_status = 'delivered' OR bpj.status = 'completed' THEN NULL
                  ELSE COALESCE(ba.last_error, NULLIF(bpj.data->>'lastError', ''),
                    CASE WHEN bpj.status = 'processing' THEN 'Legacy delivery was interrupted; verify Telegram before retrying.' ELSE NULL END)
                END
              ),
              updated_at = GREATEST(ba.updated_at, bpj.updated_at)
            FROM book_publish_jobs AS bpj
            WHERE bpj.assignment_id = ba.id;
            DROP TABLE book_publish_jobs;
          END IF;

          IF to_regclass('public.telegram_deliveries') IS NOT NULL THEN
            UPDATE book_assignments AS ba SET
              status = CASE WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN 'completed' ELSE ba.status END,
              delivery_status = CASE
                WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN 'delivered'
                WHEN td.status IN ('uncertain', 'processing', 'failed') THEN 'failed'
                ELSE ba.delivery_status
              END,
              has_content = ba.has_content OR td.status IN ('completed', 'sent', 'delivered')
                OR jsonb_array_length(CASE WHEN jsonb_typeof(td.data->'telegramMessageIds') = 'array' THEN td.data->'telegramMessageIds' ELSE '[]'::jsonb END) > 0,
              delivered_at = COALESCE(ba.delivered_at, CASE WHEN td.status IN ('completed', 'sent', 'delivered') THEN td.updated_at ELSE NULL END),
              next_retry_at = CASE
                WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered', 'uncertain', 'processing') THEN NULL
                WHEN td.status = 'failed' AND COALESCE((td.data->>'safeToRetry')::boolean, FALSE)
                  THEN COALESCE(ba.next_retry_at, NULLIF(td.data->>'retryAfterAt', '')::bigint, migration_now)
                ELSE ba.next_retry_at
              END,
              telegram_message_ids = CASE
                WHEN jsonb_array_length(ba.telegram_message_ids) = 0 AND jsonb_typeof(td.data->'telegramMessageIds') = 'array'
                  THEN td.data->'telegramMessageIds'
                ELSE ba.telegram_message_ids
              END,
              delivery_uncertain = CASE
                WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN FALSE
                ELSE ba.delivery_uncertain OR td.status IN ('uncertain', 'processing')
              END,
              last_error = CASE
                WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN NULL
                ELSE COALESCE(ba.last_error, NULLIF(td.data->>'lastError', ''))
              END,
              data = ba.data || jsonb_build_object(
                'status', CASE WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN 'completed' ELSE ba.data->>'status' END,
                'deliveryState', CASE WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN 'delivered' WHEN td.status IN ('uncertain', 'processing', 'failed') THEN 'failed' ELSE ba.data->>'deliveryState' END,
                'deliveryStatus', CASE WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN 'delivered' WHEN td.status IN ('uncertain', 'processing', 'failed') THEN 'failed' ELSE ba.data->>'deliveryStatus' END,
                'deliveryUncertain', CASE
                  WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN FALSE
                  ELSE ba.delivery_uncertain OR td.status IN ('uncertain', 'processing')
                END,
                'telegramMessageIds', CASE
                  WHEN jsonb_array_length(ba.telegram_message_ids) = 0 AND jsonb_typeof(td.data->'telegramMessageIds') = 'array'
                    THEN td.data->'telegramMessageIds'
                  ELSE ba.telegram_message_ids
                END,
                'deliveredAt', CASE WHEN td.status IN ('completed', 'sent', 'delivered') THEN td.updated_at ELSE ba.delivered_at END,
                'nextRetryAt', CASE
                  WHEN ba.delivery_status <> 'delivered' AND td.status = 'failed' AND COALESCE((td.data->>'safeToRetry')::boolean, FALSE)
                    THEN COALESCE(ba.next_retry_at, NULLIF(td.data->>'retryAfterAt', '')::bigint, migration_now)
                  WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered', 'uncertain', 'processing') THEN NULL
                  ELSE ba.next_retry_at
                END,
                'lastDeliveryError', CASE
                  WHEN ba.delivery_status = 'delivered' OR td.status IN ('completed', 'sent', 'delivered') THEN NULL
                  ELSE COALESCE(ba.last_error, NULLIF(td.data->>'lastError', ''))
                END
              ),
              updated_at = GREATEST(ba.updated_at, td.updated_at)
            FROM telegram_deliveries AS td
            WHERE td.assignment_id = ba.id;
            DROP TABLE telegram_deliveries;
          END IF;
        END;
        $channel_queue_migration$;
      `;

      // Quizzes now run only on the website; this poll map has no remaining readers.
      await sql`DROP TABLE IF EXISTS book_quiz_poll_map`.catch(() => undefined);
    })().catch(error => {
      queueSchemaPromise = null;
      throw error;
    });
  }
  await queueSchemaPromise;
}

function ensureLocalMigrated(): void {
  if (localMigrated) return;
  localMigrated = true;
  try {
    const assignments = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
    if (!assignments.length) return;
    const legacyJobs = readJson<Array<{ assignmentId: string; scheduledAt?: number; status?: string; attemptCount?: number; lastError?: string }>>(LEGACY_JOBS_PATH, []);
    const legacyDeliveries = readJson<Array<{ assignmentId: string; status?: string; telegramMessageIds?: number[]; lastError?: string }>>(LEGACY_DELIVERIES_PATH, []);
    const jobById = new Map(legacyJobs.map(j => [j.assignmentId, j]));
    const delById = new Map(legacyDeliveries.map(d => [d.assignmentId, d]));
    let changed = false;

    const updated = assignments.map(item => {
      const normalized = normalizeAssignmentForStorage(item);
      const job = jobById.get(item.id);
      const del = delById.get(item.id);
      if (job?.scheduledAt && !normalized.scheduledDeliveryAt) {
        normalized.scheduledDeliveryAt = job.scheduledAt;
        changed = true;
      }
      if (del?.telegramMessageIds?.length && (!normalized.telegramMessageIds || !normalized.telegramMessageIds.length)) {
        normalized.telegramMessageIds = del.telegramMessageIds;
        changed = true;
      }
      if (del?.status === 'uncertain' && !normalized.deliveryUncertain) {
        normalized.deliveryUncertain = true;
        normalized.deliveryState = 'failed';
        changed = true;
      }
      if (item.deliveryState !== normalized.deliveryState || item.scheduledDeliveryAt !== normalized.scheduledDeliveryAt) {
        changed = true;
      }
      return normalized;
    });

    if (changed) {
      writeJson(ASSIGNMENTS_PATH, updated);
    }
  } catch {}
}

export async function recordDeliveryLog(entry: Omit<TelegramDeliveryLogEntry, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): Promise<TelegramDeliveryLogEntry> {
  const fullEntry: TelegramDeliveryLogEntry = {
    id: entry.id || randomUUID(),
    userId: entry.userId,
    courseId: entry.courseId,
    lessonId: entry.lessonId,
    triggerType: entry.triggerType,
    attemptNumber: Math.max(1, Math.trunc(entry.attemptNumber || 1)),
    deliveryResult: entry.deliveryResult,
    telegramMessageIds: Array.isArray(entry.telegramMessageIds) ? entry.telegramMessageIds : [],
    errorCode: entry.errorCode || null,
    errorDetails: entry.errorDetails || null,
    isPermanentError: Boolean(entry.isPermanentError),
    retryAfterSeconds: entry.retryAfterSeconds ?? null,
    durationMs: Math.max(0, Math.trunc(entry.durationMs || 0)),
    createdAt: entry.createdAt || Date.now(),
  };

  try {
    const sql = getDb();
    if (sql) {
      await ensureDeliveryQueueSchema(sql);
      await sql`
        INSERT INTO telegram_delivery_logs (
          id, user_id, course_id, lesson_id, trigger_type, attempt_number,
          delivery_result, telegram_message_ids, error_code, error_details,
          is_permanent_error, retry_after_seconds, duration_ms, created_at
        ) VALUES (
          ${fullEntry.id}, ${fullEntry.userId}, ${fullEntry.courseId}, ${fullEntry.lessonId},
          ${fullEntry.triggerType}, ${fullEntry.attemptNumber}, ${fullEntry.deliveryResult},
          ${JSON.stringify(fullEntry.telegramMessageIds)}::jsonb, ${fullEntry.errorCode},
          ${fullEntry.errorDetails}, ${fullEntry.isPermanentError}, ${fullEntry.retryAfterSeconds},
          ${fullEntry.durationMs}, ${fullEntry.createdAt}
        )
      `;
    }
  } catch (err) {
    console.warn('[DeliveryQueue] Failed writing persistent delivery log to Postgres (continuing with local log):', err);
  }

  try {
    const existing = readJson<TelegramDeliveryLogEntry[]>(LOGS_PATH, []);
    existing.push(fullEntry);
    writeJson(LOGS_PATH, existing.slice(-1000));
  } catch {}

  return fullEntry;
}

export async function listDeliveryLogs(
  userId: string,
  options: { courseId?: string; lessonId?: string; limit?: number } = {},
): Promise<TelegramDeliveryLogEntry[]> {
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = options.lessonId
      ? await sql`
          SELECT * FROM telegram_delivery_logs
          WHERE user_id = ${userId} AND lesson_id = ${options.lessonId}
          ORDER BY created_at DESC LIMIT ${limit}
        `
      : options.courseId
        ? await sql`
            SELECT * FROM telegram_delivery_logs
            WHERE user_id = ${userId} AND course_id = ${options.courseId}
            ORDER BY created_at DESC LIMIT ${limit}
          `
        : await sql`
            SELECT * FROM telegram_delivery_logs
            WHERE user_id = ${userId}
            ORDER BY created_at DESC LIMIT ${limit}
          `;
    return rows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      userId: String(r.user_id),
      courseId: r.course_id ? String(r.course_id) : null,
      lessonId: r.lesson_id ? String(r.lesson_id) : null,
      triggerType: String(r.trigger_type) as DeliveryTriggerType,
      attemptNumber: Number(r.attempt_number || 1),
      deliveryResult: String(r.delivery_result) as DeliveryLogResult,
      telegramMessageIds: Array.isArray(r.telegram_message_ids) ? r.telegram_message_ids.map(Number) : [],
      errorCode: r.error_code ? String(r.error_code) : null,
      errorDetails: r.error_details ? String(r.error_details) : null,
      isPermanentError: Boolean(r.is_permanent_error),
      retryAfterSeconds: r.retry_after_seconds != null ? Number(r.retry_after_seconds) : null,
      durationMs: Number(r.duration_ms || 0),
      createdAt: Number(r.created_at),
    }));
  }

  return readJson<TelegramDeliveryLogEntry[]>(LOGS_PATH, [])
    .filter(item => item.userId === userId)
    .filter(item => (!options.lessonId || item.lessonId === options.lessonId))
    .filter(item => (!options.courseId || item.courseId === options.courseId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

/**
 * Acquires the application-level PostgreSQL advisory lock (913741629) inside a transaction
 * and claims a short lease row in `scheduler_locks` so pooled Postgres (PgBouncer) cleanly
 * isolates overlapping scheduler executions across workers.
 */
export async function acquireSchedulerDistributedLock(
  ownerId: string,
  now = Date.now(),
  leaseMs = 120_000,
): Promise<{ acquired: boolean; reason?: string }> {
  const sql = getDb();
  if (!sql) {
    return { acquired: true };
  }
  await ensureDeliveryQueueSchema(sql);

  const pool = !process.env.VITEST ? getDbPool() : null;
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const adv = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_xact_lock($1) AS locked',
        [TELEGRAM_SCHEDULER_ADVISORY_LOCK_ID],
      );
      if (!adv.rows[0]?.locked) {
        await client.query('ROLLBACK');
        return { acquired: false, reason: 'advisory_lock_held' };
      }

      const leaseRes = await client.query<{ owner_id: string }>(
        `INSERT INTO scheduler_locks (lock_key, owner_id, acquired_at, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (lock_key) DO UPDATE SET
           owner_id = EXCLUDED.owner_id,
           acquired_at = EXCLUDED.acquired_at,
           expires_at = EXCLUDED.expires_at
         WHERE scheduler_locks.expires_at <= $3 OR scheduler_locks.owner_id = $2
         RETURNING owner_id`,
        [SCHEDULER_LOCK_KEY, ownerId, now, now + leaseMs],
      );
      await client.query('COMMIT');
      if (!leaseRes.rows.length || leaseRes.rows[0].owner_id !== ownerId) {
        return { acquired: false, reason: 'distributed_lease_held' };
      }
      return { acquired: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // Fallback for HTTP-only test SQL or environments without WebSocket Pool
  const leaseRows = await sql`
    INSERT INTO scheduler_locks (lock_key, owner_id, acquired_at, expires_at)
    VALUES (${SCHEDULER_LOCK_KEY}, ${ownerId}, ${now}, ${now + leaseMs})
    ON CONFLICT (lock_key) DO UPDATE SET
      owner_id = EXCLUDED.owner_id,
      acquired_at = EXCLUDED.acquired_at,
      expires_at = EXCLUDED.expires_at
    WHERE scheduler_locks.expires_at <= ${now} OR scheduler_locks.owner_id = ${ownerId}
    RETURNING owner_id
  `;
  if (!leaseRows.length || String(leaseRows[0].owner_id) !== ownerId) {
    return { acquired: false, reason: 'distributed_lease_held' };
  }
  return { acquired: true };
}

export async function releaseSchedulerDistributedLock(
  ownerId: string,
  meta: { tickAt: number; durationMs: number; lastError?: string | null; successful?: boolean },
): Promise<void> {
  const sql = getDb();
  if (!sql) return;
  try {
    await ensureDeliveryQueueSchema(sql);
    await sql`
      UPDATE scheduler_locks
      SET expires_at = 0,
          last_tick_at = ${meta.tickAt},
          last_successful_tick_at = CASE WHEN ${Boolean(meta.successful)} THEN ${meta.tickAt} ELSE last_successful_tick_at END,
          last_tick_duration_ms = ${meta.durationMs},
          last_error = ${meta.lastError || null}
      WHERE lock_key = ${SCHEDULER_LOCK_KEY} AND owner_id = ${ownerId}
    `;
  } catch (err) {
    console.warn('[SchedulerLock] Failed updating/releasing scheduler lease:', err);
  }
}

/** Refreshes the distributed scheduler lease while a cycle is still running. */
export async function renewSchedulerDistributedLock(
  ownerId: string,
  now = Date.now(),
  leaseMs = 120_000,
): Promise<boolean> {
  const sql = getDb();
  if (!sql) return true;
  try {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      UPDATE scheduler_locks
      SET expires_at = ${now + leaseMs}
      WHERE lock_key = ${SCHEDULER_LOCK_KEY} AND owner_id = ${ownerId}
      RETURNING owner_id
    `;
    return rows.length > 0;
  } catch (error) {
    console.error('[SchedulerLock] Could not renew scheduler lease:', error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Recovers lessons stuck in intermediate `generating` or `sending` states for > 5 minutes.
 * Never blindly re-sends a lesson whose prior `sending` attempt may have reached Telegram.
 */
export async function recoverStaleLessons(now = Date.now()): Promise<StaleRecoverySummary> {
  const staleBefore = now - STALE_STATE_TIMEOUT_MS;
  const summary: StaleRecoverySummary = { recoveredGenerating: 0, markedUncertainSending: 0 };
  const uncertainMsg = 'Backend restarted or timed out while sending (>5m stale); delivery status uncertain—verify Telegram channel before manual resend.';

  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);

    const recoveredGen = await sql`
      UPDATE book_assignments
      SET delivery_status = 'pending',
          data = jsonb_set(jsonb_set(data, '{deliveryState}', '"pending"'::jsonb), '{deliveryStatus}', '"pending"'::jsonb),
          updated_at = ${now}
      WHERE delivery_status = 'generating' AND updated_at < ${staleBefore}
      RETURNING id, book_id, user_id
    `;
    summary.recoveredGenerating = recoveredGen.length;
    for (const row of recoveredGen) {
      await recordDeliveryLog({
        userId: String(row.user_id),
        courseId: String(row.book_id),
        lessonId: String(row.id),
        triggerType: 'recovery',
        attemptNumber: 1,
        deliveryResult: 'recovered',
        telegramMessageIds: [],
        errorCode: 'STALE_GENERATING_RECOVERED',
        errorDetails: 'Returned stale generating lesson (>5m) back to pending state.',
        isPermanentError: false,
        retryAfterSeconds: null,
        durationMs: 0,
      });
    }

    const stuckSending = await sql`
      UPDATE book_assignments
      SET delivery_status = 'failed',
          delivery_uncertain = TRUE,
          next_retry_at = NULL,
          last_error = ${uncertainMsg},
          data = jsonb_set(
            jsonb_set(
              jsonb_set(
                jsonb_set(data, '{deliveryState}', '"failed"'::jsonb),
                '{deliveryStatus}', '"failed"'::jsonb
              ),
              '{deliveryUncertain}', 'true'::jsonb
            ),
            '{lastDeliveryError}', to_jsonb(${uncertainMsg}::text)
          ),
          updated_at = ${now}
      WHERE delivery_status = 'sending' AND updated_at < ${staleBefore}
      RETURNING id, book_id, user_id, retry_count, telegram_message_ids
    `;
    summary.markedUncertainSending = stuckSending.length;
    for (const row of stuckSending) {
      await recordDeliveryLog({
        userId: String(row.user_id),
        courseId: String(row.book_id),
        lessonId: String(row.id),
        triggerType: 'recovery',
        attemptNumber: Number(row.retry_count || 0) + 1,
        deliveryResult: 'uncertain',
        telegramMessageIds: Array.isArray(row.telegram_message_ids) ? row.telegram_message_ids.map(Number) : [],
        errorCode: 'STALE_SENDING_UNCERTAIN',
        errorDetails: uncertainMsg,
        isPermanentError: false,
        retryAfterSeconds: null,
        durationMs: 0,
      });
    }
    return summary;
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  let modified = false;
  for (let i = 0; i < all.length; i += 1) {
    const item = all[i];
    const state = deriveCanonicalDeliveryState(item);
    if (state === 'generating' && item.updatedAt < staleBefore) {
      all[i] = { ...item, deliveryState: 'pending', deliveryStatus: 'pending', updatedAt: now };
      summary.recoveredGenerating += 1;
      modified = true;
      await recordDeliveryLog({
        userId: item.userId,
        courseId: item.bookId,
        lessonId: item.id,
        triggerType: 'recovery',
        attemptNumber: (item.retryCount || 0) + 1,
        deliveryResult: 'recovered',
        telegramMessageIds: item.telegramMessageIds || [],
        errorCode: 'STALE_GENERATING_RECOVERED',
        errorDetails: 'Returned stale generating lesson (>5m) back to pending state.',
        isPermanentError: false,
        retryAfterSeconds: null,
        durationMs: 0,
      });
    } else if (state === 'sending' && item.updatedAt < staleBefore) {
      all[i] = {
        ...item,
        deliveryState: 'failed',
        deliveryStatus: 'failed',
        deliveryUncertain: true,
        nextRetryAt: null,
        lastDeliveryError: uncertainMsg,
        updatedAt: now,
      };
      summary.markedUncertainSending += 1;
      modified = true;
      await recordDeliveryLog({
        userId: item.userId,
        courseId: item.bookId,
        lessonId: item.id,
        triggerType: 'recovery',
        attemptNumber: (item.retryCount || 0) + 1,
        deliveryResult: 'uncertain',
        telegramMessageIds: item.telegramMessageIds || [],
        errorCode: 'STALE_SENDING_UNCERTAIN',
        errorDetails: uncertainMsg,
        isPermanentError: false,
        retryAfterSeconds: null,
        durationMs: 0,
      });
    }
  }
  if (modified) writeJson(ASSIGNMENTS_PATH, all);
  return summary;
}

/**
 * Lightweight indexed query that fetches ONLY due lessons (`pending`, `ready`, or retryable `failed`),
 * without loading all lessons from the database on every polling tick.
 */
export async function queryDueLessons(now = Date.now(), limit = 25): Promise<BookAssignmentRecord[]> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT ba.*
      FROM book_assignments ba
      INNER JOIN books b ON b.id = ba.book_id
      LEFT JOIN book_publish_settings bps ON bps.user_id = ba.user_id
      WHERE ba.status NOT IN ('completed', 'superseded')
        AND COALESCE(bps.paused, FALSE) = FALSE
        AND COALESCE((b.data->>'autoPublish')::boolean, TRUE) = TRUE
        AND COALESCE(b.data->>'status', 'ready') <> 'paused'
        AND COALESCE(ba.data->>'deliveryStatus', '') <> 'cancelled'
        AND (
          (ba.delivery_status IN ('ready', 'pending') AND ba.scheduled_delivery_at IS NOT NULL AND ba.scheduled_delivery_at <= ${now})
          OR (
            ba.delivery_status = 'failed'
            AND COALESCE(ba.delivery_uncertain, FALSE) = FALSE
            AND ba.next_retry_at IS NOT NULL
            AND ba.next_retry_at <= ${now}
            AND ba.retry_count < ${MAX_DELIVERY_ATTEMPTS}
          )
        )
      ORDER BY COALESCE(ba.next_retry_at, ba.scheduled_delivery_at) ASC, ba.scheduled_date ASC, ba.start_pdf_page ASC
      LIMIT ${limit}
    `;
    return rows.map(r => hydrateAssignmentFromRow(r as Record<string, unknown>));
  }

  ensureLocalMigrated();
  const books = readJson<BookRecord[]>(BOOKS_PATH, []);
  const pausedUsers = new Set(
    readJson<Array<{ userId: string; paused: boolean }>>(PAUSED_SETTINGS_PATH, [])
      .filter(s => s.paused)
      .map(s => s.userId),
  );
  const bookById = new Map(books.map(b => [b.id, b]));
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);

  return all
    .map(item => normalizeAssignmentForStorage(item, bookById.get(item.bookId) || null))
    .filter(item => {
      if (item.status === 'completed' || item.status === 'superseded') return false;
      if (item.deliveryStatus === 'cancelled') return false;
      if (pausedUsers.has(item.userId)) return false;
      const book = bookById.get(item.bookId);
      if (!book || book.autoPublish === false || book.status === 'paused') return false;
      const state = deriveCanonicalDeliveryState(item);
      if ((state === 'ready' || state === 'pending') && item.scheduledDeliveryAt && item.scheduledDeliveryAt <= now) {
        return true;
      }
      if (
        state === 'failed' &&
        !item.deliveryUncertain &&
        item.nextRetryAt &&
        item.nextRetryAt <= now &&
        (item.retryCount || 0) < MAX_DELIVERY_ATTEMPTS
      ) {
        return true;
      }
      return false;
    })
    .sort((a, b) => (a.nextRetryAt || a.scheduledDeliveryAt || 0) - (b.nextRetryAt || b.scheduledDeliveryAt || 0))
    .slice(0, limit);
}

export async function claimLessonForGenerating(lessonId: string, now = Date.now()): Promise<boolean> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      UPDATE book_assignments
      SET delivery_status = 'generating',
          data = jsonb_set(jsonb_set(data, '{deliveryState}', '"generating"'::jsonb), '{deliveryStatus}', '"generating"'::jsonb),
          updated_at = ${now}
      WHERE id = ${lessonId}
        AND delivery_status = 'pending'
        AND status NOT IN ('completed', 'superseded')
      RETURNING id
    `;
    return rows.length > 0;
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  const idx = all.findIndex(item => item.id === lessonId && deriveCanonicalDeliveryState(item) === 'pending' && item.status !== 'completed' && item.status !== 'superseded');
  if (idx < 0) return false;
  all[idx] = { ...all[idx], deliveryState: 'generating', deliveryStatus: 'generating', updatedAt: now };
  writeJson(ASSIGNMENTS_PATH, all);
  return true;
}

export async function markLessonReady(
  lessonId: string,
  scheduledDeliveryAt: number | null,
  now = Date.now(),
  patch?: Partial<BookAssignmentRecord>,
): Promise<void> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`SELECT * FROM book_assignments WHERE id = ${lessonId} LIMIT 1`;
    if (!rows[0]) return;
    const current = hydrateAssignmentFromRow(rows[0] as Record<string, unknown>);
    const next: BookAssignmentRecord = {
      ...current,
      ...patch,
      deliveryState: 'ready',
      deliveryStatus: 'scheduled',
      hasContent: true,
      scheduledDeliveryAt: scheduledDeliveryAt ?? current.scheduledDeliveryAt ?? null,
      updatedAt: now,
    };
    await sql`
      UPDATE book_assignments
      SET status = ${next.status},
          delivery_status = 'ready',
          has_content = TRUE,
          scheduled_delivery_at = ${next.scheduledDeliveryAt},
          data = ${JSON.stringify(next)}::jsonb,
          updated_at = ${now}
      WHERE id = ${lessonId}
    `;
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  const idx = all.findIndex(item => item.id === lessonId);
  if (idx >= 0) {
    all[idx] = {
      ...all[idx],
      ...patch,
      deliveryState: 'ready',
      deliveryStatus: 'scheduled',
      hasContent: true,
      scheduledDeliveryAt: scheduledDeliveryAt ?? all[idx].scheduledDeliveryAt ?? null,
      updatedAt: now,
    };
    writeJson(ASSIGNMENTS_PATH, all);
  }
}

/**
 * Atomically claims a lesson ready or retryable-failed for Telegram sending.
 * Enforces `delivery_status IN ('ready', 'failed') AND has_content = TRUE AND delivery_uncertain = FALSE`.
 */
export async function claimLessonForSending(
  lessonId: string,
  now = Date.now(),
  options: { allowUncertainManualResend?: boolean; allowPendingManual?: boolean } = {},
): Promise<BookAssignmentRecord | null> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const allowUncertain = Boolean(options.allowUncertainManualResend);
    const allowPending = Boolean(options.allowPendingManual);
    const rows = await sql`
      UPDATE book_assignments
      SET delivery_status = 'sending',
          data = jsonb_set(jsonb_set(data, '{deliveryState}', '"sending"'::jsonb), '{deliveryStatus}', '"sending"'::jsonb),
          updated_at = ${now}
      WHERE id = ${lessonId}
        AND status <> 'superseded'
        AND has_content = TRUE
        AND (
          delivery_status IN ('ready', 'failed')
          OR (${allowPending} AND delivery_status IN ('pending', 'delivered'))
        )
        AND (${allowUncertain} OR COALESCE(delivery_uncertain, FALSE) = FALSE)
      RETURNING *
    `;
    if (!rows.length) return null;
    return hydrateAssignmentFromRow(rows[0] as Record<string, unknown>);
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  const idx = all.findIndex(item => item.id === lessonId);
  if (idx < 0) return null;
  const current = normalizeAssignmentForStorage(all[idx]);
  const state = deriveCanonicalDeliveryState(current);
  const statusAllowed =
    state === 'ready' ||
    state === 'failed' ||
    (options.allowPendingManual && (state === 'pending' || state === 'delivered'));
  if (!statusAllowed || !current.hasContent || current.status === 'superseded') return null;
  if (current.deliveryUncertain && !options.allowUncertainManualResend) return null;

  const claimed: BookAssignmentRecord = {
    ...current,
    deliveryState: 'sending',
    deliveryStatus: 'sending',
    updatedAt: now,
  };
  all[idx] = claimed;
  writeJson(ASSIGNMENTS_PATH, all);
  return claimed;
}

export async function markLessonDelivered(
  lessonId: string,
  telegramMessageIds: number[],
  now = Date.now(),
): Promise<BookAssignmentRecord | null> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`SELECT * FROM book_assignments WHERE id = ${lessonId} LIMIT 1`;
    if (!rows[0]) return null;
    const current = hydrateAssignmentFromRow(rows[0] as Record<string, unknown>);
    const next: BookAssignmentRecord = {
      ...current,
      status: 'completed',
      deliveryState: 'delivered',
      deliveryStatus: 'sent',
      deliveredAt: now,
      nextRetryAt: null,
      lastDeliveryError: undefined,
      deliveryUncertain: false,
      telegramMessageIds,
      hasContent: true,
      updatedAt: now,
    };
    await sql`
      UPDATE book_assignments
      SET status = 'completed',
          delivery_status = 'delivered',
          has_content = TRUE,
          delivered_at = ${now},
          next_retry_at = NULL,
          last_error = NULL,
          delivery_uncertain = FALSE,
          telegram_message_ids = ${JSON.stringify(telegramMessageIds)}::jsonb,
          data = ${JSON.stringify(next)}::jsonb,
          updated_at = ${now}
      WHERE id = ${lessonId}
    `;
    const local = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
    const lIdx = local.findIndex(item => item.id === lessonId);
    if (lIdx >= 0) {
      local[lIdx] = next;
      writeJson(ASSIGNMENTS_PATH, local);
    }
    return next;
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  const idx = all.findIndex(item => item.id === lessonId);
  if (idx < 0) return null;
  const next: BookAssignmentRecord = {
    ...all[idx],
    status: 'completed',
    deliveryState: 'delivered',
    deliveryStatus: 'sent',
    deliveredAt: now,
    nextRetryAt: null,
    lastDeliveryError: undefined,
    deliveryUncertain: false,
    telegramMessageIds,
    hasContent: true,
    updatedAt: now,
  };
  all[idx] = next;
  writeJson(ASSIGNMENTS_PATH, all);
  return next;
}

export async function markLessonFailed(
  lessonId: string,
  failure: {
    errorMessage: string;
    isPermanent: boolean;
    isUncertain: boolean;
    retryAfterSeconds?: number | null;
    partialMessageIds?: number[];
  },
  now = Date.now(),
): Promise<{ assignment: BookAssignmentRecord | null; scheduledRetryAt: number | null; attemptNumber: number }> {
  const sql = getDb();
  let current: BookAssignmentRecord | null = null;
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`SELECT * FROM book_assignments WHERE id = ${lessonId} LIMIT 1`;
    if (rows[0]) current = hydrateAssignmentFromRow(rows[0] as Record<string, unknown>);
  } else {
    ensureLocalMigrated();
    const local = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
    current = local.find(item => item.id === lessonId) || null;
  }
  if (!current) {
    return { assignment: null, scheduledRetryAt: null, attemptNumber: 1 };
  }

  const nextAttemptNumber = (current.retryCount || 0) + 1;
  const canScheduleRetry =
    !failure.isPermanent &&
    !failure.isUncertain &&
    nextAttemptNumber < MAX_DELIVERY_ATTEMPTS;
  const nextRetryAt = canScheduleRetry
    ? now + computeNextRetryDelayMs(nextAttemptNumber, failure.retryAfterSeconds)
    : null;
  const mergedMessageIds = failure.partialMessageIds?.length
    ? Array.from(new Set([...(current.telegramMessageIds || []), ...failure.partialMessageIds]))
    : current.telegramMessageIds || [];

  const next: BookAssignmentRecord = {
    ...current,
    deliveryState: 'failed',
    deliveryStatus: 'failed',
    retryCount: nextAttemptNumber,
    nextRetryAt,
    deliveryUncertain: Boolean(failure.isUncertain),
    lastDeliveryError: failure.errorMessage,
    telegramMessageIds: mergedMessageIds,
    updatedAt: now,
  };

  if (sql) {
    await sql`
      UPDATE book_assignments
      SET delivery_status = 'failed',
          retry_count = ${nextAttemptNumber},
          next_retry_at = ${nextRetryAt},
          delivery_uncertain = ${Boolean(failure.isUncertain)},
          last_error = ${failure.errorMessage},
          telegram_message_ids = ${JSON.stringify(mergedMessageIds)}::jsonb,
          data = ${JSON.stringify(next)}::jsonb,
          updated_at = ${now}
      WHERE id = ${lessonId}
    `;
  }

  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []);
  const idx = all.findIndex(item => item.id === lessonId);
  if (idx >= 0) {
    all[idx] = next;
    writeJson(ASSIGNMENTS_PATH, all);
  }

  return { assignment: next, scheduledRetryAt: nextRetryAt, attemptNumber: nextAttemptNumber };
}

export async function getDeliveryQueueDiagnostics(): Promise<DeliveryQueueDiagnostics> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const [lockRows, logRows, countsRows, nextRows] = await Promise.all([
      sql`SELECT * FROM scheduler_locks WHERE lock_key = ${SCHEDULER_LOCK_KEY} LIMIT 1`,
      sql`SELECT * FROM telegram_delivery_logs ORDER BY created_at DESC LIMIT 1`,
      sql`SELECT delivery_status, COUNT(*) AS cnt, SUM(CASE WHEN delivery_uncertain THEN 1 ELSE 0 END) AS uncertain_cnt
          FROM book_assignments WHERE status <> 'superseded' GROUP BY delivery_status`,
      sql`SELECT MIN(COALESCE(next_retry_at, scheduled_delivery_at)) AS next_at
          FROM book_assignments
          WHERE status NOT IN ('completed', 'superseded')
            AND (delivery_status IN ('pending', 'ready') OR (delivery_status = 'failed' AND next_retry_at IS NOT NULL))`,
    ]);

    const countMap = new Map<string, number>();
    let uncertainCount = 0;
    for (const r of countsRows) {
      countMap.set(String(r.delivery_status), Number(r.cnt || 0));
      uncertainCount += Number(r.uncertain_cnt || 0);
    }
    const lockRow = lockRows[0] as Record<string, unknown> | undefined;
    const lastLog = logRows[0] as Record<string, unknown> | undefined;

    return {
      lastTickAt: lockRow?.last_tick_at != null ? Number(lockRow.last_tick_at) : null,
      lastSuccessfulTickAt: lockRow?.last_successful_tick_at != null ? Number(lockRow.last_successful_tick_at) : null,
      lastTickDurationMs: lockRow?.last_tick_duration_ms != null ? Number(lockRow.last_tick_duration_ms) : null,
      lastSchedulerError: lockRow?.last_error ? String(lockRow.last_error) : null,
      lockHeld: Boolean(lockRow?.expires_at && Number(lockRow.expires_at) > Date.now()),
      lastDeliveryAttempt: lastLog
        ? {
            id: String(lastLog.id),
            userId: String(lastLog.user_id),
            courseId: lastLog.course_id ? String(lastLog.course_id) : null,
            lessonId: lastLog.lesson_id ? String(lastLog.lesson_id) : null,
            triggerType: String(lastLog.trigger_type) as DeliveryTriggerType,
            attemptNumber: Number(lastLog.attempt_number || 1),
            deliveryResult: String(lastLog.delivery_result) as DeliveryLogResult,
            telegramMessageIds: Array.isArray(lastLog.telegram_message_ids) ? lastLog.telegram_message_ids.map(Number) : [],
            errorCode: lastLog.error_code ? String(lastLog.error_code) : null,
            errorDetails: lastLog.error_details ? String(lastLog.error_details) : null,
            isPermanentError: Boolean(lastLog.is_permanent_error),
            retryAfterSeconds: lastLog.retry_after_seconds != null ? Number(lastLog.retry_after_seconds) : null,
            durationMs: Number(lastLog.duration_ms || 0),
            createdAt: Number(lastLog.created_at),
          }
        : null,
      pendingCount: countMap.get('pending') || 0,
      generatingCount: countMap.get('generating') || 0,
      readyCount: countMap.get('ready') || 0,
      sendingCount: countMap.get('sending') || 0,
      deliveredCount: countMap.get('delivered') || 0,
      failedCount: countMap.get('failed') || 0,
      uncertainCount,
      nextScheduledAt: nextRows[0]?.next_at != null ? Number(nextRows[0].next_at) : null,
    };
  }

  ensureLocalMigrated();
  const all = readJson<BookAssignmentRecord[]>(ASSIGNMENTS_PATH, []).filter(a => a.status !== 'superseded');
  const logs = readJson<TelegramDeliveryLogEntry[]>(LOGS_PATH, []).sort((a, b) => b.createdAt - a.createdAt);
  let pendingCount = 0;
  let generatingCount = 0;
  let readyCount = 0;
  let sendingCount = 0;
  let deliveredCount = 0;
  let failedCount = 0;
  let uncertainCount = 0;
  let nextScheduledAt: number | null = null;

  for (const item of all) {
    const state = deriveCanonicalDeliveryState(item);
    if (state === 'pending') pendingCount += 1;
    else if (state === 'generating') generatingCount += 1;
    else if (state === 'ready') readyCount += 1;
    else if (state === 'sending') sendingCount += 1;
    else if (state === 'delivered') deliveredCount += 1;
    else if (state === 'failed') failedCount += 1;
    if (item.deliveryUncertain) uncertainCount += 1;

    if (state === 'pending' || state === 'ready' || (state === 'failed' && item.nextRetryAt)) {
      const candidate = item.nextRetryAt ?? item.scheduledDeliveryAt ?? null;
      if (candidate && (nextScheduledAt === null || candidate < nextScheduledAt)) {
        nextScheduledAt = candidate;
      }
    }
  }

  return {
    lastTickAt: null,
    lastSuccessfulTickAt: null,
    lastTickDurationMs: null,
    lastSchedulerError: null,
    lockHeld: false,
    lastDeliveryAttempt: logs[0] || null,
    pendingCount,
    generatingCount,
    readyCount,
    sendingCount,
    deliveredCount,
    failedCount,
    uncertainCount,
    nextScheduledAt,
  };
}
