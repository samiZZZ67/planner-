import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './neon';
import { checkRateLimit, clearRateLimit, recordFailedAttempt } from './auth';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_IP_ATTEMPTS = 5;
const MAX_GLOBAL_ATTEMPTS = 12;
const GLOBAL_OWNER_BUCKET = '__owner_global__';

interface RateLimitRow {
  count: number;
  lastAttempt: number;
  blockedUntil: number;
}

let tableReady: Promise<void> | null = null;

function getRateLimitFilePath(): string {
  const dir = process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
  return path.join(dir, 'auth-rate-limit.json');
}

function readDiskStore(): Record<string, RateLimitRow> {
  if (process.env.VITEST) return {};
  try {
    const filePath = getRateLimitFilePath();
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDiskStore(store: Record<string, RateLimitRow>): void {
  if (process.env.VITEST) return;
  try {
    const filePath = getRateLimitFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2), 'utf8');
  } catch {
    // Ignore read-only filesystem errors.
  }
}

async function ensureRateLimitTable(sql: NonNullable<ReturnType<typeof getDb>>): Promise<void> {
  if (!tableReady) {
    tableReady = sql`
      CREATE TABLE IF NOT EXISTS auth_rate_limit (
        ip_address VARCHAR(128) PRIMARY KEY,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        last_attempt_at BIGINT NOT NULL,
        blocked_until BIGINT NOT NULL DEFAULT 0
      )
    `.then(() => undefined).catch(err => {
      tableReady = null;
      throw err;
    });
  }
  await tableReady;
}

export function extractLoginClientIp(req: Request): string {
  const directIp =
    req.headers.get('cf-connecting-ip')?.trim() ||
    req.headers.get('x-real-ip')?.trim();
  if (directIp) return directIp.slice(0, 96);

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1].slice(0, 96);
    }
  }
  return '127.0.0.1';
}

function evaluateRow(row: RateLimitRow | undefined, maxAttempts: number, now: number) {
  if (!row) return { allowed: true, remainingAttempts: maxAttempts, retryAfterMs: 0 };
  if (row.blockedUntil > now) {
    return { allowed: false, remainingAttempts: 0, retryAfterMs: row.blockedUntil - now };
  }
  if (now - row.lastAttempt > RATE_LIMIT_WINDOW_MS) {
    return { allowed: true, remainingAttempts: maxAttempts, retryAfterMs: 0 };
  }
  return {
    allowed: row.count < maxAttempts,
    remainingAttempts: Math.max(0, maxAttempts - row.count),
    retryAfterMs: row.count >= maxAttempts ? RATE_LIMIT_WINDOW_MS : 0,
  };
}

async function readBucket(key: string): Promise<RateLimitRow | undefined> {
  const sql = getDb();
  if (sql && !process.env.VITEST) {
    try {
      await ensureRateLimitTable(sql);
      const rows = await sql`
        SELECT failed_attempts, last_attempt_at, blocked_until
        FROM auth_rate_limit
        WHERE ip_address = ${key}
        LIMIT 1
      `;
      if (Array.isArray(rows) && rows[0]) {
        return {
          count: Number(rows[0].failed_attempts || 0),
          lastAttempt: Number(rows[0].last_attempt_at || 0),
          blockedUntil: Number(rows[0].blocked_until || 0),
        };
      }
      return undefined;
    } catch {
      // Fall back to disk store on transient DB errors.
    }
  }
  return readDiskStore()[key];
}

async function writeBucket(key: string, row: RateLimitRow | null): Promise<void> {
  const sql = getDb();
  if (sql && !process.env.VITEST) {
    try {
      await ensureRateLimitTable(sql);
      if (!row) {
        await sql`DELETE FROM auth_rate_limit WHERE ip_address = ${key}`;
      } else {
        await sql`
          INSERT INTO auth_rate_limit (ip_address, failed_attempts, last_attempt_at, blocked_until)
          VALUES (${key}, ${row.count}, ${row.lastAttempt}, ${row.blockedUntil})
          ON CONFLICT (ip_address) DO UPDATE SET
            failed_attempts = EXCLUDED.failed_attempts,
            last_attempt_at = EXCLUDED.last_attempt_at,
            blocked_until = EXCLUDED.blocked_until
        `;
      }
      return;
    } catch {
      // Fall back to disk store.
    }
  }
  const store = readDiskStore();
  if (!row) delete store[key];
  else store[key] = row;
  writeDiskStore(store);
}

export async function checkPersistentRateLimit(ip: string): Promise<{
  allowed: boolean;
  remainingAttempts: number;
  retryAfterMs: number;
}> {
  const mem = checkRateLimit(ip);
  if (!mem.allowed) return mem;

  const now = Date.now();
  const [ipRow, globalRow] = await Promise.all([
    readBucket(`ip:${ip}`),
    readBucket(GLOBAL_OWNER_BUCKET),
  ]);
  const ipStatus = evaluateRow(ipRow, MAX_IP_ATTEMPTS, now);
  if (!ipStatus.allowed) return ipStatus;

  const globalStatus = evaluateRow(globalRow, MAX_GLOBAL_ATTEMPTS, now);
  if (!globalStatus.allowed) return globalStatus;

  return {
    allowed: true,
    remainingAttempts: Math.min(mem.remainingAttempts, ipStatus.remainingAttempts, globalStatus.remainingAttempts),
    retryAfterMs: 0,
  };
}

export async function recordPersistentFailedAttempt(ip: string): Promise<{
  remainingAttempts: number;
  blockedUntil: number;
}> {
  const memResult = recordFailedAttempt(ip);
  const now = Date.now();

  const bump = async (key: string, maxAttempts: number): Promise<RateLimitRow> => {
    const current = await readBucket(key);
    const active = current && now - current.lastAttempt <= RATE_LIMIT_WINDOW_MS
      ? current
      : { count: 0, lastAttempt: now, blockedUntil: 0 };
    const nextCount = active.count + 1;
    const next: RateLimitRow = {
      count: nextCount,
      lastAttempt: now,
      blockedUntil: nextCount >= maxAttempts ? now + RATE_LIMIT_WINDOW_MS : active.blockedUntil,
    };
    await writeBucket(key, next);
    return next;
  };

  const [ipRow, globalRow] = await Promise.all([
    bump(`ip:${ip}`, MAX_IP_ATTEMPTS),
    bump(GLOBAL_OWNER_BUCKET, MAX_GLOBAL_ATTEMPTS),
  ]);

  return {
    remainingAttempts: Math.min(
      memResult.remainingAttempts,
      Math.max(0, MAX_IP_ATTEMPTS - ipRow.count),
      Math.max(0, MAX_GLOBAL_ATTEMPTS - globalRow.count),
    ),
    blockedUntil: Math.max(memResult.blockedUntil, ipRow.blockedUntil, globalRow.blockedUntil),
  };
}

export async function clearPersistentRateLimit(ip: string): Promise<void> {
  clearRateLimit(ip);
  await Promise.all([
    writeBucket(`ip:${ip}`, null),
    writeBucket(GLOBAL_OWNER_BUCKET, null),
  ]);
}
