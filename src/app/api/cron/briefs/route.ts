import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { runScheduledDeliveryCycle, getSchedulerStatus, initScheduler } from '@/lib/server/scheduler';

export async function GET(request: Request) {
  const secret = process.env.BRIEFS_CRON_SECRET?.trim() || process.env.BOOKS_CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader);
  const provided = Buffer.from(bearerMatch?.[1] || '', 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  initScheduler();
  const status = getSchedulerStatus();
  return NextResponse.json({
    ok: true,
    scheduler: status,
  });
}

export async function POST(request: Request) {
  const secret = process.env.BRIEFS_CRON_SECRET?.trim() || process.env.BOOKS_CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader);
  const provided = Buffer.from(bearerMatch?.[1] || '', 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  initScheduler();

  const now = Date.now();
  console.log(`[API /api/cron/briefs] Manual or external cron trigger received at ${new Date(now).toISOString()}`);
  const result = await runScheduledDeliveryCycle(now);

  const hasExecutionFailure = Boolean(
    result.errors.length > 0
    || result.bookJobs.failed > 0
    || result.scheduledMessages.failed > 0
    || (result.briefs && result.briefs.failed > 0)
  );
  const ok = !hasExecutionFailure;

  return NextResponse.json({
    ok,
    errors: result.errors,
    briefs: result.briefs,
    bookJobs: result.bookJobs,
    scheduledMessages: result.scheduledMessages,
    durationMs: result.durationMs,
  }, { status: ok ? 200 : 503 });
}
