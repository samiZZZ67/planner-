import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './neon';
import {
  deriveCanonicalDeliveryState,
  ensureDeliveryQueueSchema,
  normalizeAssignmentForStorage,
} from './telegram/deliveryQueue';
import type { BookAssignmentRecord } from '../books/types';

const ASSIGNMENTS_PATH = path.join(process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data'), 'book-assignments.json');

function readAll(): BookAssignmentRecord[] {
  try {
    const value = JSON.parse(fs.readFileSync(ASSIGNMENTS_PATH, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeAll(assignments: BookAssignmentRecord[]) {
  fs.mkdirSync(path.dirname(ASSIGNMENTS_PATH), { recursive: true });
  const temporary = `${ASSIGNMENTS_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(assignments, null, 2), 'utf8');
  try {
    fs.renameSync(temporary, ASSIGNMENTS_PATH);
  } catch {
    fs.copyFileSync(temporary, ASSIGNMENTS_PATH);
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function hydrateRow(row: Record<string, unknown>): BookAssignmentRecord {
  const data = (row.data && typeof row.data === 'object' ? row.data : {}) as BookAssignmentRecord;
  const colStatus = typeof row.delivery_status === 'string' ? row.delivery_status : undefined;
  return {
    ...data,
    ...(row.scheduled_delivery_at != null ? { scheduledDeliveryAt: Number(row.scheduled_delivery_at) } : {}),
    ...(colStatus ? { deliveryState: colStatus as BookAssignmentRecord['deliveryState'] } : {}),
    ...(row.has_content !== undefined ? { hasContent: Boolean(row.has_content) } : {}),
    ...(row.retry_count !== undefined ? { retryCount: Number(row.retry_count) } : {}),
    ...(row.next_retry_at !== undefined ? { nextRetryAt: row.next_retry_at != null ? Number(row.next_retry_at) : null } : {}),
    ...(typeof row.last_error === 'string' && row.last_error ? { lastDeliveryError: row.last_error } : {}),
    ...(Array.isArray(row.telegram_message_ids) ? { telegramMessageIds: row.telegram_message_ids.map(Number) } : {}),
    ...(row.delivered_at != null ? { deliveredAt: Number(row.delivered_at) } : {}),
    ...(row.delivery_uncertain !== undefined ? { deliveryUncertain: Boolean(row.delivery_uncertain) } : {}),
  };
}

export async function listBookAssignments(userId: string, bookId: string) {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT data, scheduled_delivery_at, delivery_status, has_content, retry_count,
             next_retry_at, last_error, telegram_message_ids, delivered_at, delivery_uncertain
      FROM book_assignments
      WHERE book_id = ${bookId} AND user_id = ${userId} AND status <> 'superseded'
      ORDER BY scheduled_date, start_pdf_page
    `;
    return rows.map(row => hydrateRow(row as Record<string, unknown>));
  }
  return readAll().filter(item => item.bookId === bookId && item.userId === userId && item.status !== 'superseded')
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.startPdfPage - b.startPdfPage);
}

export async function replaceDraftAssignments(userId: string, bookId: string, assignments: BookAssignmentRecord[]) {
  const normalizedList = assignments.map(item => normalizeAssignmentForStorage(item));
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`UPDATE book_assignments SET status = 'superseded', updated_at = ${Date.now()}
      WHERE book_id = ${bookId} AND user_id = ${userId} AND status = 'draft'`;
    for (const assignment of normalizedList) {
      const state = deriveCanonicalDeliveryState(assignment);
      await sql`
        INSERT INTO book_assignments (
          id, book_id, user_id, scheduled_date, start_pdf_page, end_pdf_page, status,
          scheduled_delivery_at, delivery_status, has_content, retry_count, next_retry_at,
          last_error, telegram_message_ids, delivered_at, delivery_uncertain, data, created_at, updated_at
        ) VALUES (
          ${assignment.id}, ${bookId}, ${userId}, ${assignment.scheduledDate},
          ${assignment.startPdfPage}, ${assignment.endPdfPage}, ${assignment.status},
          ${assignment.scheduledDeliveryAt ?? null}, ${state}, ${Boolean(assignment.hasContent)},
          ${assignment.retryCount || 0}, ${assignment.nextRetryAt ?? null},
          ${assignment.lastDeliveryError || null}, ${JSON.stringify(assignment.telegramMessageIds || [])}::jsonb,
          ${assignment.deliveredAt ?? null}, ${Boolean(assignment.deliveryUncertain)},
          ${JSON.stringify(assignment)}::jsonb, ${assignment.updatedAt}, ${assignment.updatedAt}
        )
      `;
    }
  }
  const old = readAll().map(item => item.bookId === bookId && item.userId === userId && item.status === 'draft'
    ? { ...item, status: 'superseded' as const, updatedAt: Date.now() }
    : item);
  writeAll([...old.filter(item => !(item.bookId === bookId && item.userId === userId && normalizedList.some(next => next.id === item.id))), ...normalizedList]);
  return normalizedList;
}

export async function replacePendingAssignments(userId: string, bookId: string, assignments: BookAssignmentRecord[]) {
  const now = Date.now();
  const normalizedList = assignments.map(item => normalizeAssignmentForStorage(item));
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`UPDATE book_assignments SET status = 'superseded', updated_at = ${now}
      WHERE book_id = ${bookId} AND user_id = ${userId} AND status IN ('draft', 'approved')`;
    for (const assignment of normalizedList) {
      const state = deriveCanonicalDeliveryState(assignment);
      await sql`
        INSERT INTO book_assignments (
          id, book_id, user_id, scheduled_date, start_pdf_page, end_pdf_page, status,
          scheduled_delivery_at, delivery_status, has_content, retry_count, next_retry_at,
          last_error, telegram_message_ids, delivered_at, delivery_uncertain, data, created_at, updated_at
        ) VALUES (
          ${assignment.id}, ${bookId}, ${userId}, ${assignment.scheduledDate},
          ${assignment.startPdfPage}, ${assignment.endPdfPage}, ${assignment.status},
          ${assignment.scheduledDeliveryAt ?? null}, ${state}, ${Boolean(assignment.hasContent)},
          ${assignment.retryCount || 0}, ${assignment.nextRetryAt ?? null},
          ${assignment.lastDeliveryError || null}, ${JSON.stringify(assignment.telegramMessageIds || [])}::jsonb,
          ${assignment.deliveredAt ?? null}, ${Boolean(assignment.deliveryUncertain)},
          ${JSON.stringify(assignment)}::jsonb, ${assignment.updatedAt}, ${assignment.updatedAt}
        )
      `;
    }
  }
  const old = readAll().map(item => item.bookId === bookId && item.userId === userId && (item.status === 'draft' || item.status === 'approved')
    ? { ...item, status: 'superseded' as const, updatedAt: now }
    : item);
  writeAll([...old.filter(item => !(item.bookId === bookId && item.userId === userId && normalizedList.some(next => next.id === item.id))), ...normalizedList]);
  return normalizedList;
}

export async function updateBookAssignment(assignment: BookAssignmentRecord) {
  const normalized = normalizeAssignmentForStorage(assignment);
  const state = deriveCanonicalDeliveryState(normalized);
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      UPDATE book_assignments
      SET status = ${normalized.status},
          scheduled_date = ${normalized.scheduledDate},
          scheduled_delivery_at = COALESCE(${normalized.scheduledDeliveryAt ?? null}::bigint, scheduled_delivery_at),
          delivery_status = ${state},
          has_content = ${Boolean(normalized.hasContent)},
          retry_count = ${normalized.retryCount || 0},
          next_retry_at = ${normalized.nextRetryAt ?? null},
          last_error = ${normalized.lastDeliveryError || null},
          telegram_message_ids = ${JSON.stringify(normalized.telegramMessageIds || [])}::jsonb,
          delivered_at = ${normalized.deliveredAt ?? null},
          delivery_uncertain = ${Boolean(normalized.deliveryUncertain)},
          data = ${JSON.stringify(normalized)}::jsonb,
          updated_at = ${normalized.updatedAt}
      WHERE id = ${normalized.id} AND book_id = ${normalized.bookId} AND user_id = ${normalized.userId}
      RETURNING id
    `;
    if (!rows.length) throw new Error('Reading assignment not found.');
  }
  const assignments = readAll();
  const index = assignments.findIndex(item => item.id === normalized.id && item.bookId === normalized.bookId && item.userId === normalized.userId);
  if (index >= 0) {
    assignments[index] = normalized;
    writeAll(assignments);
  } else if (!sql) {
    throw new Error('Reading assignment not found.');
  }
  return normalized;
}

export async function findBookAssignmentById(assignmentId: string): Promise<BookAssignmentRecord | null> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    try {
      const rows = await sql`
        SELECT data, scheduled_delivery_at, delivery_status, has_content, retry_count,
               next_retry_at, last_error, telegram_message_ids, delivered_at, delivery_uncertain
        FROM book_assignments WHERE id = ${assignmentId} LIMIT 1
      `;
      if (rows[0]) {
        return hydrateRow(rows[0] as Record<string, unknown>);
      }
    } catch (err: unknown) {
      console.warn('[BookAssignments] findBookAssignmentById Neon query warning:', err instanceof Error ? err.message : err);
    }
  }
  const all = readAll();
  return all.find(item => item.id === assignmentId) || null;
}

export async function deleteBookAssignments(userId: string, bookId: string) {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    await sql`DELETE FROM book_assignments WHERE book_id = ${bookId} AND user_id = ${userId}`;
  }
  writeAll(readAll().filter(item => !(item.bookId === bookId && item.userId === userId)));
}
