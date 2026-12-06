export type ScheduledMessageType = 'book_reading' | 'daily_plan' | 'weekly_report' | 'custom_message';
export type ScheduledMessageStatus = 'scheduled' | 'processing' | 'completed' | 'failed' | 'cancelled';

export type SchedulerTriggerType = 'startup' | 'scheduler' | 'external_cron' | 'manual';

export interface ScheduledMessageRecord {
  id: string;
  userId: string;
  type: ScheduledMessageType;
  title?: string;
  content: string; // The message text, or prompt/context for AI generation
  scheduledAt: number; // Target UTC epoch milliseconds
  timezone: string;
  status: ScheduledMessageStatus;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: number | null;
  lastError: string;
  telegramMessageIds: number[];
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface AutomaticPreparationSummary {
  bookId?: string;
  status: 'idle' | 'assignment_queued' | 'retry_scheduled' | 'failed';
  message?: string;
}

export interface SchedulerExecutionResult {
  timestamp: number;
  isoTime: string;
  triggerType?: SchedulerTriggerType;
  skipped?: boolean;
  lockSkipped?: boolean;
  lockReason?: string;
  errors: string[];
  recoveredStale?: {
    recoveredGenerating: number;
    markedUncertainSending: number;
  };
  unresolved: {
    bookJobs: number;
    scheduledMessages: number;
    briefs: number;
    telegramDeliveries: number;
  };
  automaticPreparation?: AutomaticPreparationSummary;
  coursesAdvanced?: number;
  bookJobs: {
    claimed: number;
    completed: number;
    retried: number;
    failed: number;
    alreadyCompleted: number;
  };
  scheduledMessages: {
    claimed: number;
    completed: number;
    retried: number;
    failed: number;
  };
  briefs?: {
    processed: number;
    completed: number;
    skipped: number;
    retried: number;
    failed: number;
  };
  durationMs: number;
}

export interface SchedulerStatus {
  initialized: boolean;
  running: boolean;
  pid: number;
  cronExpression: string;
  startedAt: number | null;
  lastRunAt: number | null;
  lastSuccessfulRunAt: number | null;
  lastResult: SchedulerExecutionResult | null;
  consecutiveErrors: number;
  isCycleRunning: boolean;
}
