import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './neon';
import { splitBookMarkdownByPage } from './books/markdownExtractor';
import type { BookExtractionAsset, BookMarkdownDocument, BookPageRecord, BookRecord } from '../books/types';

function getBookDataDir(): string {
  return process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
}

function getBooksStorageDir(): string {
  return path.join(getBookDataDir(), 'books');
}

function getBooksIndexPath(): string {
  return path.join(getBookDataDir(), 'books.json');
}

function getBooksTombstonesPath(): string {
  return path.join(getBookDataDir(), 'book-tombstones.json');
}

let schemaReady: Promise<void> | null = null;

export interface BookTombstone {
  id: string;
  userId: string;
  deletedAt: number;
}

function readRecords(): BookRecord[] {
  try {
    const records = JSON.parse(fs.readFileSync(getBooksIndexPath(), 'utf8'));
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function writeRecords(records: BookRecord[]) {
  const indexPath = getBooksIndexPath();
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  const temporaryPath = `${indexPath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(temporaryPath, indexPath);
}

function readTombstones(): BookTombstone[] {
  try {
    const tombstones = JSON.parse(fs.readFileSync(getBooksTombstonesPath(), 'utf8'));
    return Array.isArray(tombstones) ? tombstones : [];
  } catch {
    return [];
  }
}

function writeTombstones(tombstones: BookTombstone[]) {
  const tombstonesPath = getBooksTombstonesPath();
  fs.mkdirSync(path.dirname(tombstonesPath), { recursive: true });
  const temporaryPath = `${tombstonesPath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(tombstones, null, 2), 'utf8');
  fs.renameSync(temporaryPath, tombstonesPath);
}

function addDiskTombstone(entry: BookTombstone) {
  const existing = readTombstones();
  const idx = existing.findIndex(item => item.id === entry.id && item.userId === entry.userId);
  if (idx < 0) {
    existing.push(entry);
  } else {
    existing[idx] = {
      ...existing[idx],
      deletedAt: Math.max(existing[idx].deletedAt, entry.deletedAt),
    };
  }
  writeTombstones(existing);
}

async function ensureBookSchema(sql: NonNullable<ReturnType<typeof getDb>>) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS books (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        data JSONB NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )`;
      await sql`CREATE INDEX IF NOT EXISTS idx_books_user_updated ON books(user_id, updated_at DESC)`;
      await sql`CREATE TABLE IF NOT EXISTS book_pages (
        book_id VARCHAR(64) NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        user_id VARCHAR(64) NOT NULL,
        pdf_page INTEGER NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        method VARCHAR(16) NOT NULL,
        confidence NUMERIC(5,2),
        warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
        requires_review BOOLEAN NOT NULL DEFAULT FALSE,
        reviewed_by_user BOOLEAN NOT NULL DEFAULT FALSE,
        visual_preview JSONB,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(book_id, pdf_page)
      )`;
      await sql`ALTER TABLE book_pages ADD COLUMN IF NOT EXISTS reviewed_by_user BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE book_pages ADD COLUMN IF NOT EXISTS visual_preview JSONB`;
      await sql`CREATE INDEX IF NOT EXISTS idx_book_pages_owner ON book_pages(user_id, book_id, pdf_page)`;
      await sql`CREATE TABLE IF NOT EXISTS book_files (
        book_id VARCHAR(64) PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        data BYTEA NOT NULL,
        size BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )`;
      await sql`CREATE TABLE IF NOT EXISTS book_file_chunks (
        book_id VARCHAR(64) NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        data BYTEA NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(book_id, chunk_index)
      )`;
      await sql`CREATE TABLE IF NOT EXISTS book_markdown (
        book_id VARCHAR(64) PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        user_id VARCHAR(64) NOT NULL,
        markdown TEXT NOT NULL DEFAULT '',
        book_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        manifest JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at BIGINT NOT NULL
      )`;
      await sql`CREATE TABLE IF NOT EXISTS book_assets (
        book_id VARCHAR(64) NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        user_id VARCHAR(64) NOT NULL,
        asset_path TEXT NOT NULL,
        mime_type VARCHAR(64) NOT NULL DEFAULT 'image/png',
        data BYTEA NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(book_id, asset_path)
      )`;
      await sql`CREATE TABLE IF NOT EXISTS book_tombstones (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        deleted_at BIGINT NOT NULL
      )`;
      await sql`CREATE TABLE IF NOT EXISTS staged_book_uploads (
        upload_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BYTEA NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY(upload_id, chunk_index)
      )`;
      await sql`CREATE INDEX IF NOT EXISTS idx_book_tombstones_user_deleted ON book_tombstones(user_id, deleted_at DESC)`;

      // Sync any local deletion tombstones before replaying disk records so deleted books never resurrect.
      const diskTombstones = readTombstones();
      for (const tombstone of diskTombstones) {
        await sql`INSERT INTO book_tombstones (id, user_id, deleted_at)
          VALUES (${tombstone.id}, ${tombstone.userId}, ${tombstone.deletedAt})
          ON CONFLICT (id) DO UPDATE SET deleted_at = GREATEST(book_tombstones.deleted_at, EXCLUDED.deleted_at)`;
      }
      const tombstoneRows = await sql`SELECT id FROM book_tombstones`;
      const tombstonedIds = new Set<string>(tombstoneRows.map((row: any) => String(row.id)));
      if (tombstonedIds.size > 0) {
        for (const tid of tombstonedIds) {
          await sql`DELETE FROM books WHERE id = ${tid}`;
        }
      }

      const rawRecords = readRecords();
      const filteredRecords = rawRecords.filter(record => !tombstonedIds.has(record.id));
      if (filteredRecords.length !== rawRecords.length) {
        writeRecords(filteredRecords);
      }

      // Preserve book metadata and extracted pages from the pre-Neon JSON fallback (excluding deleted tombstones).
      for (const record of filteredRecords) {
        await sql`INSERT INTO books (id, user_id, data, created_at, updated_at)
          VALUES (${record.id}, ${record.userId}, ${JSON.stringify(record)}::jsonb, ${record.createdAt}, ${record.updatedAt})
          ON CONFLICT (id) DO NOTHING`;
        const localPages = (record as BookRecord & { extractedPages?: BookPageRecord[] }).extractedPages || [];
        if (localPages.length) {
          const serialized = JSON.stringify(localPages.map(page => ({ pdfPage: page.pdfPage, text: page.text, method: page.method, confidence: page.confidence, warnings: page.warnings, requiresReview: page.requiresReview, reviewedByUser: page.reviewedByUser || false, visualPreview: page.visualPreview || null, updatedAt: page.updatedAt })));
          await sql`INSERT INTO book_pages (book_id, user_id, pdf_page, text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at)
            SELECT ${record.id}, ${record.userId}, (item->>'pdfPage')::integer, item->>'text', item->>'method',
              NULLIF(item->>'confidence', 'null')::numeric, COALESCE(item->'warnings', '[]'::jsonb),
              COALESCE((item->>'requiresReview')::boolean, false), COALESCE((item->>'reviewedByUser')::boolean, false), NULLIF(item->'visualPreview', 'null'::jsonb), (item->>'updatedAt')::bigint
            FROM jsonb_array_elements(${serialized}::jsonb) AS item
            ON CONFLICT (book_id, pdf_page) DO NOTHING`;
        }
        // Migrate small existing PDF files from local disk to permanent Neon DB storage
        const diskPdfPath = path.join(getBooksStorageDir(), record.storedFilename);
        if (fs.existsSync(diskPdfPath)) {
          try {
            const diskStats = fs.statSync(diskPdfPath);
            if (diskStats.size > 0 && diskStats.size <= 8 * 1024 * 1024) {
              const diskBytes = fs.readFileSync(diskPdfPath);
              const b64 = diskBytes.toString('base64');
              await sql`INSERT INTO book_files (book_id, filename, data, size, updated_at)
                VALUES (${record.id}, ${record.storedFilename}, decode(${b64}, 'base64'), ${diskBytes.length}, ${record.updatedAt || Date.now()})
                ON CONFLICT (book_id) DO NOTHING`;
            }
          } catch {}
        }
      }
    })().catch(error => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

function getBookPagesPath(bookId: string): string {
  return path.join(getBooksStorageDir(), bookId, 'pages.json');
}

function readDiskBookPages(bookId: string): BookPageRecord[] {
  try {
    const p = getBookPagesPath(bookId);
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(data)) return data;
    }
  } catch {}
  // Backwards compatibility for legacy records with inline extractedPages
  const record = readRecords().find(b => b.id === bookId) as any;
  if (record?.extractedPages && Array.isArray(record.extractedPages)) {
    return record.extractedPages;
  }
  return [];
}

function writeDiskBookPages(bookId: string, pages: BookPageRecord[]) {
  const p = getBookPagesPath(bookId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const temporaryPath = `${p}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(pages, null, 2), 'utf8');
  fs.renameSync(temporaryPath, p);
}

export async function getBookTombstone(userId: string, id: string): Promise<BookTombstone | null> {
  const diskMatch = readTombstones().find(item => item.id === id && item.userId === userId) || null;
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`SELECT id, user_id, deleted_at FROM book_tombstones WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
    if (rows[0]) {
      const dbTombstone: BookTombstone = {
        id: String(rows[0].id),
        userId: String(rows[0].user_id),
        deletedAt: Number(rows[0].deleted_at),
      };
      if (!diskMatch || dbTombstone.deletedAt > diskMatch.deletedAt) {
        addDiskTombstone(dbTombstone);
      }
      return dbTombstone;
    }
  }
  return diskMatch;
}

export async function isBookDeleted(userId: string, id: string): Promise<boolean> {
  return Boolean(await getBookTombstone(userId, id));
}

export async function listBookTombstones(userId: string, since = 0): Promise<BookTombstone[]> {
  const byId = new Map<string, BookTombstone>();
  for (const item of readTombstones()) {
    if (item.userId === userId) {
      byId.set(item.id, item);
    }
  }
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`SELECT id, user_id, deleted_at FROM book_tombstones WHERE user_id = ${userId} ORDER BY deleted_at DESC`;
    for (const row of rows) {
      const entry: BookTombstone = {
        id: String(row.id),
        userId: String(row.user_id),
        deletedAt: Number(row.deleted_at),
      };
      const prev = byId.get(entry.id);
      if (!prev || entry.deletedAt > prev.deletedAt) {
        byId.set(entry.id, entry);
      }
    }
  }
  return [...byId.values()]
    .filter(item => item.deletedAt > since)
    .sort((a, b) => b.deletedAt - a.deletedAt);
}

export async function recordBookTombstone(userId: string, id: string, deletedAt = Date.now()): Promise<BookTombstone> {
  const tombstone: BookTombstone = { id, userId, deletedAt };
  addDiskTombstone(tombstone);
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`INSERT INTO book_tombstones (id, user_id, deleted_at)
      VALUES (${id}, ${userId}, ${deletedAt})
      ON CONFLICT (id) DO UPDATE SET deleted_at = GREATEST(book_tombstones.deleted_at, EXCLUDED.deleted_at)`;
  }
  return tombstone;
}

async function persistRecord(record: BookRecord): Promise<boolean> {
  // Strip extractedPages from the metadata record so books.json and books table don't get bloated
  const { extractedPages, ...cleanRecord } = record as any;
  if (await isBookDeleted(cleanRecord.userId, cleanRecord.id)) {
    // Respect deletion tombstone so background jobs or stale disk caches never resurrect a deleted book.
    return false;
  }
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    if (await isBookDeleted(cleanRecord.userId, cleanRecord.id)) {
      return false;
    }
    await sql`INSERT INTO books (id, user_id, data, created_at, updated_at)
      VALUES (${cleanRecord.id}, ${cleanRecord.userId}, ${JSON.stringify(cleanRecord)}::jsonb, ${cleanRecord.createdAt}, ${cleanRecord.updatedAt})
      ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`;
  }
  const records = readRecords();
  const index = records.findIndex(item => item.id === cleanRecord.id && item.userId === cleanRecord.userId);
  if (index < 0) records.push(cleanRecord);
  else {
    records[index] = cleanRecord;
  }
  writeRecords(records);
  return true;
}

export async function listBooks(userId: string): Promise<BookRecord[]> {
  const tombstones = new Set((await listBookTombstones(userId, 0)).map(t => t.id));
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`SELECT data FROM books WHERE user_id = ${userId} ORDER BY updated_at DESC`;
    return rows.map((row: any) => row.data as BookRecord).filter(book => !tombstones.has(book.id));
  }
  return readRecords()
    .filter(book => book.userId === userId && !tombstones.has(book.id))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listAllBooks(): Promise<BookRecord[]> {
  const tombstoneKeys = new Set(readTombstones().map(t => `${t.userId}:${t.id}`));
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const tombstoneRows = await sql`SELECT id, user_id FROM book_tombstones`;
    for (const row of tombstoneRows) {
      tombstoneKeys.add(`${String(row.user_id)}:${String(row.id)}`);
    }
    const rows = await sql`SELECT data FROM books ORDER BY updated_at ASC`;
    return rows
      .map((row: any) => row.data as BookRecord)
      .filter(book => !tombstoneKeys.has(`${book.userId}:${book.id}`));
  }
  return readRecords()
    .filter(book => !tombstoneKeys.has(`${book.userId}:${book.id}`))
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

export async function getBook(userId: string, id: string): Promise<BookRecord | null> {
  if (await isBookDeleted(userId, id)) return null;
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`SELECT data FROM books WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
    return rows[0]?.data as BookRecord || null;
  }
  return readRecords().find(book => book.userId === userId && book.id === id) || null;
}

export async function saveBook(record: BookRecord, pdfBytes: Uint8Array) {
  if (await isBookDeleted(record.userId, record.id)) {
    throw new Error('Cannot save book: this book ID has been permanently deleted.');
  }
  const storageDir = getBooksStorageDir();
  fs.mkdirSync(storageDir, { recursive: true });
  const diskPath = path.join(storageDir, record.storedFilename);
  fs.writeFileSync(diskPath, pdfBytes, { flag: 'wx' });
  try {
    await persistRecord(record);
    const sql = getDb();
    if (sql) {
      await ensureBookSchema(sql);
      const buffer = Buffer.from(pdfBytes);
      const singleInsertLimit = 8 * 1024 * 1024;
      const chunkBytes = 4 * 1024 * 1024;
      try {
        if (buffer.length <= singleInsertLimit) {
          const b64 = buffer.toString('base64');
          await sql`
            INSERT INTO book_files (book_id, filename, data, size, updated_at)
            VALUES (${record.id}, ${record.storedFilename}, decode(${b64}, 'base64'), ${buffer.length}, ${Date.now()})
            ON CONFLICT (book_id) DO UPDATE SET
              filename = EXCLUDED.filename,
              data = EXCLUDED.data,
              size = EXCLUDED.size,
              updated_at = EXCLUDED.updated_at
          `;
        } else {
          // Store large PDFs/books in bounded 4 MB chunks (up to 3 concurrent queries)
          await sql`DELETE FROM book_file_chunks WHERE book_id = ${record.id}`;
          await sql`DELETE FROM book_files WHERE book_id = ${record.id}`;
          const now = Date.now();
          const slices: Array<{ chunkIndex: number; sliceB64: string }> = [];
          let chunkIndex = 0;
          for (let offset = 0; offset < buffer.length; offset += chunkBytes) {
            slices.push({
              chunkIndex,
              sliceB64: buffer.subarray(offset, offset + chunkBytes).toString('base64'),
            });
            chunkIndex += 1;
          }
          const batchSize = 3;
          for (let i = 0; i < slices.length; i += batchSize) {
            await Promise.all(
              slices.slice(i, i + batchSize).map(item =>
                sql`
                  INSERT INTO book_file_chunks (book_id, chunk_index, data, updated_at)
                  VALUES (${record.id}, ${item.chunkIndex}, decode(${item.sliceB64}, 'base64'), ${now})
                  ON CONFLICT (book_id, chunk_index) DO UPDATE SET
                    data = EXCLUDED.data,
                    updated_at = EXCLUDED.updated_at
                `
              )
            );
          }
        }
      } catch (dbFileErr) {
        // Disk copy and book metadata row are already persisted; log warning rather than aborting large uploads
        console.warn(`[Books] Warning storing binary file in Postgres for book ${record.id} (disk copy preserved):`, dbFileErr);
      }
    }
  } catch (error) {
    fs.rmSync(diskPath, { force: true });
    throw error;
  }
  return record;
}

export async function updateBook(record: BookRecord) {
  const updated = { ...record, updatedAt: Date.now() };
  await persistRecord(updated);
  return updated;
}

export async function saveBookPages(book: BookRecord, pages: BookPageRecord[]) {
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    if (pages.length) {
      const serialized = JSON.stringify(pages.map(page => ({ ...page, bookId: undefined, reviewedByUser: page.reviewedByUser || false })));
      await sql`INSERT INTO book_pages (book_id, user_id, pdf_page, text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at)
        SELECT ${book.id}, ${book.userId}, (item->>'pdfPage')::integer, item->>'text', item->>'method',
          NULLIF(item->>'confidence', 'null')::numeric, COALESCE(item->'warnings', '[]'::jsonb),
          COALESCE((item->>'requiresReview')::boolean, false), COALESCE((item->>'reviewedByUser')::boolean, true), NULLIF(item->'visualPreview', 'null'::jsonb), (item->>'updatedAt')::bigint
        FROM jsonb_array_elements(${serialized}::jsonb) AS item
        ON CONFLICT (book_id, pdf_page) DO UPDATE SET text = EXCLUDED.text, method = EXCLUDED.method,
          confidence = EXCLUDED.confidence, warnings = EXCLUDED.warnings, requires_review = EXCLUDED.requires_review, reviewed_by_user = EXCLUDED.reviewed_by_user, visual_preview = EXCLUDED.visual_preview, updated_at = EXCLUDED.updated_at`;
    }
  }

  // Disk persistence: store page records in dedicated pages.json
  const prior = readDiskBookPages(book.id);
  const pageMap = new Map(prior.map(page => [page.pdfPage, page]));
  for (const page of pages) pageMap.set(page.pdfPage, page);
  const merged = [...pageMap.values()].sort((a, b) => a.pdfPage - b.pdfPage);
  writeDiskBookPages(book.id, merged);
}

export interface BookPagesStats {
  totalExpected: number;
  totalExtracted: number;
  extractedPageNumbers: number[];
  missingPageNumbers: number[];
  needsReviewCount: number;
  unreviewedCount: number;
  ocrCount: number;
  emptyCount: number;
  isComplete: boolean;
}

export async function getBookPagesStats(
  userId: string,
  bookId: string,
  startPage: number,
  endPage: number
): Promise<BookPagesStats> {
  const sql = getDb();
  let pages: Array<{ pdfPage: number; method: string; requiresReview: boolean; reviewedByUser: boolean }>;
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`
      SELECT pdf_page, method, requires_review, reviewed_by_user
      FROM book_pages
      WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page BETWEEN ${startPage} AND ${endPage}
      ORDER BY pdf_page
    `;
    pages = rows.map((r: any) => ({
      pdfPage: Number(r.pdf_page),
      method: String(r.method),
      requiresReview: Boolean(r.requires_review),
      reviewedByUser: Boolean(r.reviewed_by_user),
    }));
  } else {
    const book = readRecords().find(b => b.id === bookId && b.userId === userId);
    if (!book) {
      pages = [];
    } else {
      const diskPages = readDiskBookPages(bookId);
      pages = diskPages
        .filter(p => p.pdfPage >= startPage && p.pdfPage <= endPage)
        .map(p => ({
          pdfPage: p.pdfPage,
          method: p.method,
          requiresReview: Boolean(p.requiresReview),
          reviewedByUser: Boolean(p.reviewedByUser),
        }));
    }
  }

  const extractedSet = new Set(pages.map(p => p.pdfPage));
  const missingPageNumbers: number[] = [];
  for (let p = startPage; p <= endPage; p++) {
    if (!extractedSet.has(p)) missingPageNumbers.push(p);
  }

  const extractedPageNumbers = pages.map(p => p.pdfPage).sort((a, b) => a - b);
  const totalExpected = endPage - startPage + 1;
  const needsReviewCount = pages.filter(p => p.requiresReview).length;
  const unreviewedCount = pages.filter(p => p.requiresReview && !p.reviewedByUser).length;
  const ocrCount = pages.filter(p => p.method === 'ocr').length;
  const emptyCount = pages.filter(p => p.method === 'empty').length;

  return {
    totalExpected,
    totalExtracted: pages.length,
    extractedPageNumbers,
    missingPageNumbers,
    needsReviewCount,
    unreviewedCount,
    ocrCount,
    emptyCount,
    isComplete: missingPageNumbers.length === 0,
  };
}

export async function listBookPages(
  userId: string,
  bookId: string,
  fromPage?: number,
  toPage?: number,
  options?: { summaryOnly?: boolean }
): Promise<BookPageRecord[]> {
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = fromPage !== undefined && toPage !== undefined
      ? (options?.summaryOnly
          ? await sql`SELECT book_id, pdf_page, '' AS text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at FROM book_pages WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page BETWEEN ${fromPage} AND ${toPage} ORDER BY pdf_page`
          : await sql`SELECT book_id, pdf_page, text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at FROM book_pages WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page BETWEEN ${fromPage} AND ${toPage} ORDER BY pdf_page`)
      : (options?.summaryOnly
          ? await sql`SELECT book_id, pdf_page, '' AS text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at FROM book_pages WHERE book_id = ${bookId} AND user_id = ${userId} ORDER BY pdf_page`
          : await sql`SELECT book_id, pdf_page, text, method, confidence, warnings, requires_review, reviewed_by_user, visual_preview, updated_at FROM book_pages WHERE book_id = ${bookId} AND user_id = ${userId} ORDER BY pdf_page`);
    return rows.map((row: any) => ({
      bookId: row.book_id, pdfPage: Number(row.pdf_page), text: row.text, method: row.method,
      confidence: row.confidence === null ? null : Number(row.confidence),
      warnings: Array.isArray(row.warnings) ? row.warnings : [], requiresReview: Boolean(row.requires_review), reviewedByUser: Boolean(row.reviewed_by_user), visualPreview: row.visual_preview || undefined, updatedAt: Number(row.updated_at),
    }));
  }
  const record = readRecords().find(book => book.id === bookId && book.userId === userId);
  if (!record) return [];
  const diskPages = readDiskBookPages(bookId);
  const filtered = diskPages.filter(page => fromPage === undefined || toPage === undefined || (page.pdfPage >= fromPage && page.pdfPage <= toPage));
  if (options?.summaryOnly) {
    return filtered.map(p => ({ ...p, text: '' }));
  }
  return filtered;
}

export async function markBookPageReviewed(userId: string, bookId: string, pdfPage: number) {
  const pages = await listBookPages(userId, bookId, pdfPage, pdfPage);
  const page = pages[0];
  if (!page) throw new Error('Extracted page not found.');
  const reviewed = { ...page, reviewedByUser: true, requiresReview: false, updatedAt: Date.now() };
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`UPDATE book_pages SET reviewed_by_user = TRUE, requires_review = FALSE, updated_at = ${reviewed.updatedAt} WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page = ${pdfPage}`;
  }
  const diskPages = readDiskBookPages(bookId);
  const updatedDiskPages = diskPages.map(item => item.pdfPage === pdfPage ? reviewed : item);
  writeDiskBookPages(bookId, updatedDiskPages);
  return reviewed;
}

export async function approveAllBookPages(userId: string, bookId: string, startPage: number, endPage: number) {
  const now = Date.now();
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`UPDATE book_pages SET reviewed_by_user = TRUE, requires_review = FALSE, updated_at = ${now} WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page BETWEEN ${startPage} AND ${endPage}`;
  }
  const diskPages = readDiskBookPages(bookId);
  const updatedDiskPages = diskPages.map(item => {
    if (item.pdfPage >= startPage && item.pdfPage <= endPage) {
      return { ...item, reviewedByUser: true, requiresReview: false, updatedAt: now };
    }
    return item;
  });
  writeDiskBookPages(bookId, updatedDiskPages);

  const book = await getBook(userId, bookId);
  if (book) {
    const updatedBook = await updateBook({
      ...book,
      extractionStatus: 'completed',
      extractionMessage: 'All extracted pages have been reviewed and approved. Ready for planning and study.',
      updatedAt: now,
    });
    const stats = await getBookPagesStats(userId, bookId, startPage, endPage);
    return { book: updatedBook, stats };
  }
  const stats = await getBookPagesStats(userId, bookId, startPage, endPage);
  return { book: null, stats };
}

export async function updateBookPageText(userId: string, bookId: string, pdfPage: number, text: string): Promise<BookPageRecord> {
  const pages = await listBookPages(userId, bookId, pdfPage, pdfPage);
  const page = pages[0];
  if (!page) throw new Error(`Extracted page ${pdfPage} not found.`);
  const cleanText = typeof text === 'string' ? text : '';
  const isNowNotEmpty = cleanText.trim().length > 0;
  const updatedPage: BookPageRecord = {
    ...page,
    text: cleanText,
    method: isNowNotEmpty && page.method === 'empty' ? 'ocr' : page.method,
    requiresReview: false,
    reviewedByUser: true,
    warnings: isNowNotEmpty ? page.warnings.filter(w => !/empty|unreadable/i.test(w)) : page.warnings,
    updatedAt: Date.now(),
  };

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`UPDATE book_pages SET
      text = ${updatedPage.text},
      method = ${updatedPage.method},
      requires_review = FALSE,
      reviewed_by_user = TRUE,
      warnings = ${JSON.stringify(updatedPage.warnings)}::jsonb,
      updated_at = ${updatedPage.updatedAt}
      WHERE book_id = ${bookId} AND user_id = ${userId} AND pdf_page = ${pdfPage}`;
  }

  const diskPages = readDiskBookPages(bookId);
  const updatedDiskPages = diskPages.map(item => item.pdfPage === pdfPage ? updatedPage : item);
  writeDiskBookPages(bookId, updatedDiskPages);
  return updatedPage;
}

function writeFullBufferSync(fd: number, buf: Buffer): void {
  let written = 0;
  while (written < buf.length) {
    written += fs.writeSync(fd, buf, written, buf.length - written);
  }
}

async function withDbRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, attempt * 350));
      }
    }
  }
  throw lastError;
}

async function fetchChunksSequentiallyWithFallback(params: {
  indices: number[];
  fetchWholeChunk: (idx: number) => Promise<Buffer | null>;
  fetchChunkLength: (idx: number) => Promise<number>;
  fetchChunkSlice: (idx: number, offset: number, sliceBytes: number) => Promise<Buffer | null>;
  missingError: (idx: number) => string;
  onChunk: (idx: number, buf: Buffer) => void;
}): Promise<void> {
  const fallbackSliceBytes = 512 * 1024;
  for (const idx of params.indices) {
    try {
      const whole = await withDbRetry(() => params.fetchWholeChunk(idx), 2);
      if (!whole) {
        throw new Error(params.missingError(idx));
      }
      params.onChunk(idx, whole);
    } catch (wholeErr) {
      const totalLen = await withDbRetry(() => params.fetchChunkLength(idx), 2).catch(() => 0);
      if (totalLen <= 0) {
        throw wholeErr;
      }
      const parts: Buffer[] = [];
      for (let offset = 0; offset < totalLen; offset += fallbackSliceBytes) {
        const slice = await withDbRetry(() => params.fetchChunkSlice(idx, offset, fallbackSliceBytes), 3);
        if (!slice) {
          throw new Error(params.missingError(idx));
        }
        parts.push(slice);
      }
      params.onChunk(idx, Buffer.concat(parts));
    }
  }
}

async function streamFileAtomically(
  diskPath: string,
  streamToFd: (writeChunk: (buf: Buffer) => void) => Promise<void>,
): Promise<boolean> {
  const tmpPath = `${diskPath}.${process.pid}.${Date.now()}.tmp`;
  let fd: number | null = null;
  let bytesWritten = 0;
  try {
    fd = fs.openSync(tmpPath, 'w');
    await streamToFd(buf => {
      if (buf.length > 0) {
        writeFullBufferSync(fd!, buf);
        bytesWritten += buf.length;
      }
    });
    fs.closeSync(fd);
    fd = null;
    if (bytesWritten <= 0) {
      fs.rmSync(tmpPath, { force: true });
      return false;
    }
    fs.renameSync(tmpPath, diskPath);
    return true;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

export async function getBookPdfPath(userId: string, id: string): Promise<string | null> {
  const record = await getBook(userId, id);
  if (!record) return null;
  const storageDir = getBooksStorageDir();
  fs.mkdirSync(storageDir, { recursive: true });
  const diskPath = path.join(storageDir, record.storedFilename);

  if (fs.existsSync(diskPath)) {
    try {
      const stats = fs.statSync(diskPath);
      if (stats.size > 0) return diskPath;
    } catch {}
  }

  // Restore PDF from Neon Postgres if missing on local ephemeral container
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    try {
      // 1. Check single-row legacy table (`book_files`), falling back to 512 KB bytea slices
      // if a legacy row exceeds Neon's 64 MiB HTTP response limit or hits a socket timeout.
      try {
        const rows = await withDbRetry(
          () => sql`
            SELECT encode(data, 'base64') AS data_base64
            FROM book_files
            WHERE book_id = ${id}
            LIMIT 1
          `,
          2,
        );
        if (rows.length && rows[0].data_base64) {
          const buf = Buffer.from(String(rows[0].data_base64), 'base64');
          const wrote = await streamFileAtomically(diskPath, async write => {
            write(buf);
          });
          if (wrote) return diskPath;
        }
      } catch (singleFileErr) {
        const lenRows = await sql`
          SELECT length(data) AS byte_len
          FROM book_files
          WHERE book_id = ${id}
          LIMIT 1
        `.catch(() => []);
        const totalBytes = Number(lenRows[0]?.byte_len || 0);
        if (totalBytes > 0) {
          const sliceBytes = 512 * 1024;
          const wrote = await streamFileAtomically(diskPath, async write => {
            for (let offset = 0; offset < totalBytes; offset += sliceBytes) {
              const sliceRows = await withDbRetry(
                () => sql`
                  SELECT encode(substr(data, ${offset + 1}, ${sliceBytes}), 'base64') AS data_base64
                  FROM book_files
                  WHERE book_id = ${id}
                  LIMIT 1
                `,
                3,
              );
              if (!sliceRows[0]?.data_base64) {
                throw new Error(`Missing book_files slice at offset ${offset} for book ${id}.`);
              }
              write(Buffer.from(String(sliceRows[0].data_base64), 'base64'));
            }
          });
          if (wrote) return diskPath;
        } else {
          console.warn(`[Books] Single-file lookup warning for book ${id}:`, singleFileErr);
        }
      }

      // 2. Restore chunked uploads (`book_file_chunks`) sequentially one chunk (or 512 KB slice)
      // at a time so large PDFs never exceed Neon's 64 MiB cap or drop TLS sockets.
      const indexRows = await sql`
        SELECT chunk_index
        FROM book_file_chunks
        WHERE book_id = ${id}
        ORDER BY chunk_index ASC
      `;
      const chunkIndices = Array.from(
        new Set<number>(
          indexRows
            .map((r: Record<string, unknown>) => Number(r.chunk_index))
            .filter((n: number) => Number.isInteger(n) && n >= 0)
        )
      ).sort((a, b) => a - b);

      if (chunkIndices.length) {
        const wrote = await streamFileAtomically(diskPath, async write => {
          await fetchChunksSequentiallyWithFallback({
            indices: chunkIndices,
            fetchWholeChunk: async chunkIdx => {
              const rows = await sql`
                SELECT chunk_index, encode(data, 'base64') AS data_base64
                FROM book_file_chunks
                WHERE book_id = ${id} AND chunk_index = ${chunkIdx}
                LIMIT 1
              `;
              const match =
                rows.find((r: Record<string, unknown>) => Number(r.chunk_index) === chunkIdx) ?? rows[0];
              return match?.data_base64 ? Buffer.from(String(match.data_base64), 'base64') : null;
            },
            fetchChunkLength: async chunkIdx => {
              const lenRows = await sql`
                SELECT length(data) AS byte_len
                FROM book_file_chunks
                WHERE book_id = ${id} AND chunk_index = ${chunkIdx}
                LIMIT 1
              `;
              return Number(lenRows[0]?.byte_len || 0);
            },
            fetchChunkSlice: async (chunkIdx, offset, sliceBytes) => {
              const sliceRows = await sql`
                SELECT encode(substr(data, ${offset + 1}, ${sliceBytes}), 'base64') AS data_base64
                FROM book_file_chunks
                WHERE book_id = ${id} AND chunk_index = ${chunkIdx}
                LIMIT 1
              `;
              return sliceRows[0]?.data_base64
                ? Buffer.from(String(sliceRows[0].data_base64), 'base64')
                : null;
            },
            missingError: chunkIdx => `Missing chunk #${chunkIdx} in database for book ${id}.`,
            onChunk: (_idx, buf) => write(buf),
          });
        });
        if (wrote) return diskPath;
      }
    } catch (err) {
      console.error(`[Books] Error restoring PDF from database for book ${id}:`, err);
    }
  }

  if (fs.existsSync(diskPath)) {
    try {
      const stats = fs.statSync(diskPath);
      if (stats.size > 0) return diskPath;
    } catch {}
  }
  return null;
}

function getBookExtractedDir(bookId: string): string {
  return path.join(getBooksStorageDir(), bookId, 'extracted');
}

function normalizeBookAssetPath(rawAssetPath: string): string | null {
  const cleaned = rawAssetPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('..')) return null;
  if (!/^images\/[A-Za-z0-9._-]+$/.test(cleaned)) return null;
  if (!/\.(?:png|jpe?g|webp|gif)$/i.test(cleaned)) return null;
  return cleaned;
}

function guessAssetMime(assetPath: string): string {
  const ext = path.extname(assetPath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function listExtractedDiskAssetPaths(bookId: string): string[] {
  const imagesDir = path.join(getBookExtractedDir(bookId), 'images');
  try {
    return fs.readdirSync(imagesDir, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => `images/${entry.name}`)
      .sort();
  } catch {
    return [];
  }
}

export async function saveBookMarkdownExtraction(
  book: BookRecord,
  extraction: {
    markdown: string;
    bookJson: Record<string, unknown>;
    manifest: Record<string, unknown>;
    assets: BookExtractionAsset[];
    pages: BookPageRecord[];
  },
): Promise<BookMarkdownDocument> {
  const now = Date.now();
  const extractedDir = getBookExtractedDir(book.id);
  const imagesDir = path.join(extractedDir, 'images');

  // Remove any legacy page-previews folder if it existed for this book.
  fs.rmSync(path.join(getBooksStorageDir(), book.id, 'page-previews'), { recursive: true, force: true });

  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(extractedDir, 'book.md'), extraction.markdown, 'utf8');
  fs.writeFileSync(path.join(extractedDir, 'book.json'), JSON.stringify(extraction.bookJson, null, 2), 'utf8');
  fs.writeFileSync(path.join(extractedDir, 'manifest.json'), JSON.stringify(extraction.manifest, null, 2), 'utf8');

  const assetPaths: string[] = [];
  for (const asset of extraction.assets) {
    const safePath = normalizeBookAssetPath(asset.assetPath);
    if (!safePath) continue;
    assetPaths.push(safePath);
    if (asset.data) {
      fs.writeFileSync(path.join(extractedDir, safePath), asset.data);
    }
  }

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`
      INSERT INTO book_markdown (book_id, user_id, markdown, book_json, manifest, updated_at)
      VALUES (${book.id}, ${book.userId}, ${extraction.markdown}, ${JSON.stringify(extraction.bookJson)}::jsonb, ${JSON.stringify(extraction.manifest)}::jsonb, ${now})
      ON CONFLICT (book_id) DO UPDATE SET
        markdown = EXCLUDED.markdown,
        book_json = EXCLUDED.book_json,
        manifest = EXCLUDED.manifest,
        updated_at = EXCLUDED.updated_at
    `;

    try {
      await sql`DELETE FROM book_assets WHERE book_id = ${book.id}`;
      const validAssets = extraction.assets
        .map(asset => ({ asset, safePath: normalizeBookAssetPath(asset.assetPath) }))
        .filter((item): item is { asset: BookExtractionAsset; safePath: string } => Boolean(item.safePath && item.asset.data));

      const batchSize = 5;
      for (let i = 0; i < validAssets.length; i += batchSize) {
        await Promise.all(
          validAssets.slice(i, i + batchSize).map(({ asset, safePath }) => {
            const b64 = asset.data!.toString('base64');
            return sql`
              INSERT INTO book_assets (book_id, user_id, asset_path, mime_type, data, updated_at)
              VALUES (${book.id}, ${book.userId}, ${safePath}, ${asset.mimeType}, decode(${b64}, 'base64'), ${now})
              ON CONFLICT (book_id, asset_path) DO UPDATE SET
                mime_type = EXCLUDED.mime_type,
                data = EXCLUDED.data,
                updated_at = EXCLUDED.updated_at
            `;
          })
        );
      }
    } catch (assetDbErr) {
      console.warn(`[Books] Warning persisting book assets in Postgres for book ${book.id} (disk copy preserved):`, assetDbErr);
    }
  }

  // Write authoritative per-page Markdown slices so downstream tools never re-extract.
  await saveBookPages(book, extraction.pages);
  writeDiskBookPages(book.id, extraction.pages);

  return {
    bookId: book.id,
    markdown: extraction.markdown,
    bookJson: extraction.bookJson,
    manifest: extraction.manifest,
    assetPaths: assetPaths.sort(),
    updatedAt: now,
  };
}

export async function getBookMarkdown(userId: string, id: string): Promise<BookMarkdownDocument | null> {
  const book = await getBook(userId, id);
  if (!book) return null;

  const extractedDir = getBookExtractedDir(id);
  const mdPath = path.join(extractedDir, 'book.md');
  const jsonPath = path.join(extractedDir, 'book.json');
  const manifestPath = path.join(extractedDir, 'manifest.json');

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`
      SELECT markdown, book_json, manifest, updated_at
      FROM book_markdown
      WHERE book_id = ${id} AND user_id = ${userId}
      LIMIT 1
    `;
    if (rows[0]) {
      const markdown = String(rows[0].markdown || '');
      const bookJson = (rows[0].book_json && typeof rows[0].book_json === 'object') ? rows[0].book_json : undefined;
      const manifest = (rows[0].manifest && typeof rows[0].manifest === 'object') ? rows[0].manifest : undefined;
      const assetRows = await sql`
        SELECT asset_path FROM book_assets WHERE book_id = ${id} AND user_id = ${userId} ORDER BY asset_path
      `;
      const assetPaths = assetRows.map((r: any) => String(r.asset_path));

      try {
        if (!fs.existsSync(mdPath)) {
          fs.mkdirSync(extractedDir, { recursive: true });
          fs.writeFileSync(mdPath, markdown, 'utf8');
          if (bookJson) fs.writeFileSync(jsonPath, JSON.stringify(bookJson, null, 2), 'utf8');
          if (manifest) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        }
      } catch {}

      return {
        bookId: id,
        markdown,
        bookJson,
        manifest,
        assetPaths,
        updatedAt: Number(rows[0].updated_at || book.updatedAt),
      };
    }
  }

  if (fs.existsSync(mdPath)) {
    const markdown = fs.readFileSync(mdPath, 'utf8');
    let bookJson: Record<string, unknown> | undefined;
    let manifest: Record<string, unknown> | undefined;
    try { bookJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch {}
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch {}
    const stats = fs.statSync(mdPath);
    return {
      bookId: id,
      markdown,
      bookJson,
      manifest,
      assetPaths: listExtractedDiskAssetPaths(id),
      updatedAt: stats.mtimeMs || book.updatedAt,
    };
  }

  // Backward compatibility fallback for pre-migration books that only have extracted book_pages.
  const legacyPages = await listBookPages(userId, id, book.startPage, book.endPage);
  if (legacyPages.length > 0) {
    const fallbackMd = legacyPages
      .map(p => `<!-- page ${p.pdfPage} -->\n\n${p.text || ''}`.trim())
      .join('\n\n');
    return {
      bookId: id,
      markdown: fallbackMd,
      assetPaths: [],
      updatedAt: book.updatedAt,
    };
  }

  return null;
}

export async function getBookMarkdownRange(
  userId: string,
  id: string,
  startPdfPage: number,
  endPdfPage: number,
): Promise<{ markdown: string; assetPaths: string[] } | null> {
  const doc = await getBookMarkdown(userId, id);
  if (!doc) return null;

  const pageMap = splitBookMarkdownByPage(doc.markdown);
  const chunks: string[] = [];
  for (let p = startPdfPage; p <= endPdfPage; p += 1) {
    const slice = pageMap.get(p);
    if (slice) {
      chunks.push(`<!-- page ${p} -->\n\n${slice}`);
    }
  }

  const markdown = chunks.length > 0 ? chunks.join('\n\n') : doc.markdown;
  const assetSet = new Set<string>();
  const regex = /!\[[^\]]*\]\((images\/[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(markdown)) !== null) {
    assetSet.add(m[1]);
  }
  return { markdown, assetPaths: Array.from(assetSet) };
}

export async function updateBookMarkdown(userId: string, id: string, markdown: string): Promise<BookMarkdownDocument> {
  const book = await getBook(userId, id);
  if (!book) throw new Error('Book not found.');
  const now = Date.now();
  const normalized = markdown.replace(/\r\n/g, '\n');
  const extractedDir = getBookExtractedDir(id);
  fs.mkdirSync(extractedDir, { recursive: true });
  fs.writeFileSync(path.join(extractedDir, 'book.md'), normalized, 'utf8');

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`
      INSERT INTO book_markdown (book_id, user_id, markdown, updated_at)
      VALUES (${id}, ${userId}, ${normalized}, ${now})
      ON CONFLICT (book_id) DO UPDATE SET
        markdown = EXCLUDED.markdown,
        updated_at = EXCLUDED.updated_at
    `;
  }

  const existingPages = await listBookPages(userId, id, book.startPage, book.endPage);
  const existingMap = new Map(existingPages.map(p => [p.pdfPage, p]));
  const pageMap = splitBookMarkdownByPage(normalized);
  const syncedPages: BookPageRecord[] = [];
  for (let p = book.startPage; p <= book.endPage; p += 1) {
    const prev = existingMap.get(p);
    const slice = (pageMap.get(p) ?? prev?.text ?? '').trim();
    syncedPages.push({
      bookId: id,
      pdfPage: p,
      text: slice,
      charCount: slice.length,
      method: slice ? (prev?.method || 'markdown') : 'empty',
      confidence: null,
      warnings: prev?.warnings || [],
      requiresReview: false,
      reviewedByUser: true,
      headings: prev?.headings,
      assetPaths: prev?.assetPaths,
      updatedAt: now,
    });
  }
  await saveBookPages(book, syncedPages);
  writeDiskBookPages(id, syncedPages);

  return {
    bookId: id,
    markdown: normalized,
    assetPaths: listExtractedDiskAssetPaths(id),
    updatedAt: now,
  };
}

export async function getBookAsset(
  userId: string,
  id: string,
  rawAssetPath: string,
): Promise<{ bytes: Buffer; mimeType: string; assetPath: string } | null> {
  const assetPath = normalizeBookAssetPath(rawAssetPath);
  if (!assetPath) return null;
  const book = await getBook(userId, id);
  if (!book) return null;

  const extractedDir = getBookExtractedDir(id);
  const diskPath = path.join(extractedDir, assetPath);
  if (fs.existsSync(diskPath)) {
    try {
      const bytes = fs.readFileSync(diskPath);
      if (bytes.byteLength > 0) {
        return { bytes, mimeType: guessAssetMime(assetPath), assetPath };
      }
    } catch {}
  }

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const rows = await sql`
      SELECT mime_type, encode(data, 'base64') AS data_base64
      FROM book_assets
      WHERE book_id = ${id} AND user_id = ${userId} AND asset_path = ${assetPath}
      LIMIT 1
    `;
    if (rows[0]?.data_base64) {
      const bytes = Buffer.from(String(rows[0].data_base64), 'base64');
      try {
        fs.mkdirSync(path.dirname(diskPath), { recursive: true });
        fs.writeFileSync(diskPath, bytes);
      } catch {}
      return {
        bytes,
        mimeType: String(rows[0].mime_type || guessAssetMime(assetPath)),
        assetPath,
      };
    }
  }

  return null;
}

export async function deleteBook(userId: string, id: string) {
  const book = await getBook(userId, id);
  if (!book) return false;
  await recordBookTombstone(userId, id, Date.now());
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    await sql`DELETE FROM books WHERE id = ${id} AND user_id = ${userId}`;
    await sql`DELETE FROM book_files WHERE book_id = ${id}`;
    await sql`DELETE FROM book_file_chunks WHERE book_id = ${id}`;
    await sql`DELETE FROM book_markdown WHERE book_id = ${id}`;
    await sql`DELETE FROM book_assets WHERE book_id = ${id}`;
  }
  const records = readRecords().filter(item => !(item.id === id && item.userId === userId));
  writeRecords(records);
  const storageDir = getBooksStorageDir();
  fs.rmSync(path.join(storageDir, book.storedFilename), { force: true });
  fs.rmSync(path.join(storageDir, id), { recursive: true, force: true });
  return true;
}

function getStagedUploadDir(uploadId: string): string {
  const safeId = uploadId.replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId) throw new Error('Invalid upload ID.');
  return path.join(getBooksStorageDir(), '_staging', safeId);
}

export async function saveStagedBookChunk(
  userId: string,
  uploadId: string,
  chunkIndex: number,
  chunkBytes: Uint8Array,
): Promise<void> {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 500) {
    throw new Error('Invalid chunk index.');
  }
  const stagingDir = getStagedUploadDir(uploadId);
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.writeFileSync(path.join(stagingDir, `${String(chunkIndex).padStart(5, '0')}.part`), chunkBytes);

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const b64 = Buffer.from(chunkBytes).toString('base64');
    await sql`
      INSERT INTO staged_book_uploads (upload_id, user_id, chunk_index, data, updated_at)
      VALUES (${uploadId}, ${userId}, ${chunkIndex}, decode(${b64}, 'base64'), ${Date.now()})
      ON CONFLICT (upload_id, chunk_index) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        data = EXCLUDED.data,
        updated_at = EXCLUDED.updated_at
    `;
  }
}

export async function cleanupStagedBookUpload(userId: string, uploadId: string): Promise<void> {
  try {
    fs.rmSync(getStagedUploadDir(uploadId), { recursive: true, force: true });
  } catch {
    // Ignore local cleanup failures
  }
  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql).catch(() => undefined);
    await sql`DELETE FROM staged_book_uploads WHERE upload_id = ${uploadId} AND user_id = ${userId}`.catch(() => undefined);
  }
}

export async function assembleStagedBookUpload(
  userId: string,
  uploadId: string,
  totalChunks: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 500) {
    throw new Error('Invalid staged chunk count.');
  }

  const stagingDir = getStagedUploadDir(uploadId);
  const diskParts: Buffer[] = [];
  let hasAllDiskParts = true;
  for (let idx = 0; idx < totalChunks; idx += 1) {
    const partPath = path.join(stagingDir, `${String(idx).padStart(5, '0')}.part`);
    if (!fs.existsSync(partPath)) {
      hasAllDiskParts = false;
      break;
    }
    diskParts.push(fs.readFileSync(partPath));
  }
  if (hasAllDiskParts && diskParts.length === totalChunks) {
    return new Uint8Array(Buffer.concat(diskParts));
  }

  const sql = getDb();
  if (sql) {
    await ensureBookSchema(sql);
    const indexRows = await sql`
      SELECT chunk_index
      FROM staged_book_uploads
      WHERE upload_id = ${uploadId} AND user_id = ${userId}
      ORDER BY chunk_index ASC
    `;
    const indices = indexRows
      .map((r: Record<string, unknown>) => Number(r.chunk_index))
      .filter((n: number) => Number.isInteger(n) && n >= 0)
      .sort((a: number, b: number) => a - b);

    if (indices.length !== totalChunks) {
      throw new Error(`Upload chunks incomplete (${indices.length}/${totalChunks}). Please retry the upload.`);
    }
    for (let idx = 0; idx < totalChunks; idx += 1) {
      if (indices[idx] !== idx) {
        throw new Error(`Missing upload chunk #${idx + 1}. Please retry the upload.`);
      }
    }

    const dbParts: Buffer[] = new Array(totalChunks);
    await fetchChunksSequentiallyWithFallback({
      indices,
      fetchWholeChunk: async idx => {
        const rows = await sql`
          SELECT chunk_index, encode(data, 'base64') AS data_base64
          FROM staged_book_uploads
          WHERE upload_id = ${uploadId} AND user_id = ${userId} AND chunk_index = ${idx}
          LIMIT 1
        `;
        const match =
          rows.find((r: Record<string, unknown>) => Number(r.chunk_index) === idx) ?? rows[0];
        return match?.data_base64 ? Buffer.from(String(match.data_base64), 'base64') : null;
      },
      fetchChunkLength: async idx => {
        const lenRows = await sql`
          SELECT length(data) AS byte_len
          FROM staged_book_uploads
          WHERE upload_id = ${uploadId} AND user_id = ${userId} AND chunk_index = ${idx}
          LIMIT 1
        `;
        return Number(lenRows[0]?.byte_len || 0);
      },
      fetchChunkSlice: async (idx, offset, sliceBytes) => {
        const sliceRows = await sql`
          SELECT encode(substr(data, ${offset + 1}, ${sliceBytes}), 'base64') AS data_base64
          FROM staged_book_uploads
          WHERE upload_id = ${uploadId} AND user_id = ${userId} AND chunk_index = ${idx}
          LIMIT 1
        `;
        return sliceRows[0]?.data_base64
          ? Buffer.from(String(sliceRows[0].data_base64), 'base64')
          : null;
      },
      missingError: idx => `Missing upload chunk #${idx + 1}. Please retry the upload.`,
      onChunk: (idx, buf) => {
        dbParts[idx] = buf;
      },
    });
    return new Uint8Array(Buffer.concat(dbParts));
  }

  throw new Error('Uploaded file chunks were incomplete on the server. Please retry.');
}
