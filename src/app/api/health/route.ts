import { NextResponse } from 'next/server';
import { checkDbConnection } from '@/lib/server/neon';
import { getSchedulerStatus } from '@/lib/server/scheduler';
import { getDeliveryQueueDiagnostics } from '@/lib/server/telegram/deliveryQueue';

export async function GET() {
  const [dbHealth, queueDiagnostics] = await Promise.all([
    checkDbConnection(),
    getDeliveryQueueDiagnostics().catch(() => null),
  ]);
  const scheduler = getSchedulerStatus();

  const lastTickTs = scheduler.lastRunAt ?? queueDiagnostics?.lastTickAt ?? null;
  const lastSuccessfulTickTs = scheduler.lastSuccessfulRunAt ?? queueDiagnostics?.lastSuccessfulTickAt ?? null;
  const lastDelivery = queueDiagnostics?.lastDeliveryAttempt
    ? {
        lessonId: queueDiagnostics.lastDeliveryAttempt.lessonId,
        courseId: queueDiagnostics.lastDeliveryAttempt.courseId,
        triggerType: queueDiagnostics.lastDeliveryAttempt.triggerType,
        result: queueDiagnostics.lastDeliveryAttempt.deliveryResult,
        attemptNumber: queueDiagnostics.lastDeliveryAttempt.attemptNumber,
        telegramMessageIds: queueDiagnostics.lastDeliveryAttempt.telegramMessageIds,
        errorCode: queueDiagnostics.lastDeliveryAttempt.errorCode,
        isPermanentError: queueDiagnostics.lastDeliveryAttempt.isPermanentError,
        at: new Date(queueDiagnostics.lastDeliveryAttempt.createdAt).toISOString(),
      }
    : null;

  return NextResponse.json(
    {
      status: 'ok',
      service: 'sams-space-backend',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      database: dbHealth.ok ? 'connected (SSL Postgres)' : 'fallback',
      databaseHealth: {
        ok: dbHealth.ok,
        error: dbHealth.ok ? null : dbHealth.message || 'Database unavailable',
      },
      scheduler: {
        initialized: scheduler.initialized,
        running: scheduler.running,
        cronExpression: scheduler.cronExpression,
        isCycleRunning: scheduler.isCycleRunning,
        consecutiveErrors: scheduler.consecutiveErrors,
        lastTickAt: lastTickTs ? new Date(lastTickTs).toISOString() : null,
        lastSuccessfulTickAt: lastSuccessfulTickTs ? new Date(lastSuccessfulTickTs).toISOString() : null,
        lastTickDurationMs: scheduler.lastResult?.durationMs ?? queueDiagnostics?.lastTickDurationMs ?? null,
        lastSchedulerError: queueDiagnostics?.lastSchedulerError ?? null,
        lockHeld: queueDiagnostics?.lockHeld ?? scheduler.isCycleRunning,
      },
      deliveryQueue: queueDiagnostics
        ? {
            pending: queueDiagnostics.pendingCount,
            generating: queueDiagnostics.generatingCount,
            ready: queueDiagnostics.readyCount,
            sending: queueDiagnostics.sendingCount,
            delivered: queueDiagnostics.deliveredCount,
            failed: queueDiagnostics.failedCount,
            uncertain: queueDiagnostics.uncertainCount,
            nextScheduledAt: queueDiagnostics.nextScheduledAt
              ? new Date(queueDiagnostics.nextScheduledAt).toISOString()
              : null,
          }
        : null,
      lastDeliveryAttempt: lastDelivery,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    },
  );
}
