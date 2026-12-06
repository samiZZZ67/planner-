import { NextResponse } from 'next/server';
import { isAuthorizedCronRequest } from '@/lib/server/cronAuth';
import { getSchedulerStatus, initScheduler, runScheduledDeliveryCycle } from '@/lib/server/scheduler';

/**
 * Authenticated external cron backup endpoint (POST /api/internal/cron/tick).
 * Shares the single authoritative scheduler execution cycle and distributed Postgres lock.
 */
export async function POST(request: Request) {
  if (!isAuthorizedCronRequest(request, ['CRON_SECRET', 'BOOKS_CRON_SECRET'])) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  initScheduler({ runImmediately: false });

  const now = Date.now();
  console.log(`[API /api/internal/cron/tick] External cron tick received at ${new Date(now).toISOString()}`);
  const result = await runScheduledDeliveryCycle(now, 'external_cron');

  const hasExecutionFailure = Boolean(
    result.errors.length > 0 ||
    result.bookJobs.failed > 0 ||
    result.scheduledMessages.failed > 0 ||
    (result.briefs && result.briefs.failed > 0),
  );
  const ok = !hasExecutionFailure;

  return NextResponse.json(
    {
      ok,
      skipped: Boolean(result.skipped),
      lockSkipped: Boolean(result.lockSkipped),
      lockReason: result.lockReason ?? null,
      recoveredStale: result.recoveredStale ?? { recoveredGenerating: 0, markedUncertainSending: 0 },
      errors: result.errors,
      unresolved: result.unresolved,
      automaticPreparation: result.automaticPreparation,
      coursesAdvanced: result.coursesAdvanced ?? 0,
      claimed: result.bookJobs.claimed + result.scheduledMessages.claimed,
      bookJobs: result.bookJobs,
      scheduledMessages: result.scheduledMessages,
      briefs: result.briefs,
      durationMs: result.durationMs,
      scheduler: getSchedulerStatus(),
    },
    { status: ok ? 200 : 503 },
  );
}
