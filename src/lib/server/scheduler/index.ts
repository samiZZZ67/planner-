import cron, { ScheduledTask } from 'node-cron';
import { runScheduledDeliveryCycle, isSchedulerCycleRunning } from './service';
import type { SchedulerExecutionResult, SchedulerStatus } from './types';

export * from './types';
export * from './scheduledMessages';
export * from './briefs';
export * from './service';

const GLOBAL_SCHEDULER_KEY = Symbol.for('__NIGHTPLANNER_CRON_SCHEDULER__');

interface GlobalSchedulerState {
  initialized: boolean;
  running: boolean;
  task: ScheduledTask | null;
  pid: number;
  cronExpression: string;
  startedAt: number | null;
  lastRunAt: number | null;
  lastSuccessfulRunAt: number | null;
  lastResult: SchedulerExecutionResult | null;
  consecutiveErrors: number;
}

const DEFAULT_POLL_CRON_EXPRESSION = '*/30 * * * * *';

function getGlobalState(): GlobalSchedulerState {
  const g = globalThis as typeof globalThis & Record<symbol, GlobalSchedulerState | undefined>;
  if (!g[GLOBAL_SCHEDULER_KEY]) {
    g[GLOBAL_SCHEDULER_KEY] = {
      initialized: false,
      running: false,
      task: null,
      pid: process.pid,
      cronExpression: DEFAULT_POLL_CRON_EXPRESSION,
      startedAt: null,
      lastRunAt: null,
      lastSuccessfulRunAt: null,
      lastResult: null,
      consecutiveErrors: 0,
    };
  }
  return g[GLOBAL_SCHEDULER_KEY]!;
}

export interface InitSchedulerOptions {
  runImmediately?: boolean;
  cronExpression?: string;
}

/**
 * Initialize the background cron scheduler.
 * Guaranteed to be called exactly once per running Node.js process.
 */
export function initScheduler(options: InitSchedulerOptions = {}): SchedulerStatus {
  const state = getGlobalState();

  if (state.initialized && state.running) {
    console.log(`[Scheduler] ℹ️ Scheduler is already active (PID: ${process.pid}). Ignoring duplicate init.`);
    return getSchedulerStatus();
  }

  const cronExpression = options.cronExpression || DEFAULT_POLL_CRON_EXPRESSION;
  state.cronExpression = cronExpression;
  state.pid = process.pid;
  state.startedAt = Date.now();
  state.initialized = true;

  console.log(`[Scheduler] 🚀 Initializing NightPlanner Background Scheduler...`);
  console.log(`[Scheduler] • Schedule: "${cronExpression}" (every 30 seconds)`);
  console.log(`[Scheduler] • Process ID: ${process.pid}`);
  console.log(`[Scheduler] • Node version: ${process.version}`);
  console.log(`[Scheduler] • Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);

  const task = cron.schedule(
    cronExpression,
    async () => {
      try {
        state.lastRunAt = Date.now();
        const res = await runScheduledDeliveryCycle(state.lastRunAt, 'scheduler');
        state.lastResult = res;
        if (res.errors.length === 0) state.lastSuccessfulRunAt = state.lastRunAt;
        state.consecutiveErrors = 0;
      } catch (err: unknown) {
        state.consecutiveErrors++;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[Scheduler] ❌ Unhandled error during scheduled cycle (streak: ${state.consecutiveErrors}): ${msg}`);
      }
    },
    {
      noOverlap: true,
    }
  );

  state.task = task;
  state.running = true;

  const shutdown = () => {
    if (state.running) {
      console.log(`[Scheduler] 🛑 Stopping background scheduler on process termination (PID: ${process.pid})...`);
      stopScheduler();
    }
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  console.log(`[Scheduler] ✅ Background scheduler successfully registered and running!`);

  // Execute immediately on startup (async background microtask so startup isn't delayed)
  if (options.runImmediately !== false) {
    queueMicrotask(async () => {
      try {
        console.log(`[Scheduler] ⚡ Running immediate startup sweep for overdue lessons & recovery...`);
        state.lastRunAt = Date.now();
        state.lastResult = await runScheduledDeliveryCycle(state.lastRunAt, 'startup');
        if (state.lastResult.errors.length === 0) state.lastSuccessfulRunAt = state.lastRunAt;
        state.consecutiveErrors = 0;
      } catch (err: unknown) {
        state.consecutiveErrors++;
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[Scheduler] ❌ Error in startup sweep:', msg);
      }
    });
  }

  return getSchedulerStatus();
}

/**
 * Stop the background scheduler
 */
export function stopScheduler(): void {
  const state = getGlobalState();
  if (state.task) {
    state.task.stop();
    state.task = null;
  }
  state.running = false;
  state.initialized = false;
  console.log(`[Scheduler] ⏹️ Scheduler stopped (PID: ${process.pid}).`);
}

/**
 * Retrieve current status of the background scheduler
 */
export function getSchedulerStatus(): SchedulerStatus {
  const state = getGlobalState();
  return {
    initialized: state.initialized,
    running: state.running,
    pid: state.pid,
    cronExpression: state.cronExpression,
    startedAt: state.startedAt,
    lastRunAt: state.lastRunAt,
    lastSuccessfulRunAt: state.lastSuccessfulRunAt,
    lastResult: state.lastResult,
    consecutiveErrors: state.consecutiveErrors,
    isCycleRunning: isSchedulerCycleRunning(),
  };
}
