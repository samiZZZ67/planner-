-- ====================================================================
-- Sam'Space - Neon Postgres Database Schema
-- Run this script in the Neon SQL Editor or via psql
-- ====================================================================

-- 1. Shared Monotonic Sequence for Delta Sync
CREATE SEQUENCE IF NOT EXISTS server_seq START WITH 1 INCREMENT BY 1;

-- 2. Sections Table
CREATE TABLE IF NOT EXISTS sections (
    id VARCHAR(64) PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    daily_target_minutes INTEGER,
    target_type VARCHAR(20) DEFAULT 'at least',
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    is_sample BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sections_server_seq ON sections (server_seq);
CREATE INDEX IF NOT EXISTS idx_sections_updated_at ON sections (updated_at);

-- 3. Tasks Table
CREATE TABLE IF NOT EXISTS tasks (
    id VARCHAR(64) PRIMARY KEY,
    date VARCHAR(10) NOT NULL, -- YYYY-MM-DD
    section_id VARCHAR(64) NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    strategy TEXT DEFAULT '',
    done_means TEXT DEFAULT '',
    estimated_minutes INTEGER NOT NULL DEFAULT 0,
    priority VARCHAR(20) NOT NULL DEFAULT 'Medium',
    must_do BOOLEAN NOT NULL DEFAULT FALSE,
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    icon TEXT DEFAULT '',
    text_color TEXT DEFAULT '',
    image TEXT,
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at BIGINT,
    "order" INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    is_sample BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_server_seq ON tasks (server_seq);
CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks (date);
CREATE INDEX IF NOT EXISTS idx_tasks_section_id ON tasks (section_id);
CREATE INDEX IF NOT EXISTS idx_tasks_updated_at ON tasks (updated_at);

-- 4. Time Logs Table
CREATE TABLE IF NOT EXISTS time_logs (
    id VARCHAR(64) PRIMARY KEY,
    task_id VARCHAR(64) NOT NULL,
    date VARCHAR(10) NOT NULL, -- YYYY-MM-DD
    minutes INTEGER NOT NULL DEFAULT 0,
    source VARCHAR(20) NOT NULL DEFAULT 'timer', -- 'timer' | 'manual'
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    is_sample BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_time_logs_server_seq ON time_logs (server_seq);
CREATE INDEX IF NOT EXISTS idx_time_logs_task_id ON time_logs (task_id);
CREATE INDEX IF NOT EXISTS idx_time_logs_date ON time_logs (date);
CREATE INDEX IF NOT EXISTS idx_time_logs_updated_at ON time_logs (updated_at);

-- 5. Days Table (Daily settings & 1-minute end of day review)
CREATE TABLE IF NOT EXISTS days (
    id VARCHAR(10) PRIMARY KEY, -- YYYY-MM-DD
    date VARCHAR(10) NOT NULL,
    free_hours NUMERIC(4,2) DEFAULT 8.0,
    review JSONB DEFAULT '{"worked":"","blocked":"","change":""}'::jsonb,
    sheet_data JSONB DEFAULT '{}'::jsonb,
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    is_sample BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_days_server_seq ON days (server_seq);
CREATE INDEX IF NOT EXISTS idx_days_updated_at ON days (updated_at);

-- 6. Rate Limiting Table (5 attempts / 15 minutes)
CREATE TABLE IF NOT EXISTS auth_rate_limit (
    ip_address VARCHAR(128) PRIMARY KEY,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    last_attempt_at BIGINT NOT NULL,
    blocked_until BIGINT NOT NULL DEFAULT 0
);

-- 7. Weekly Plans Table
CREATE TABLE IF NOT EXISTS weekly_plans (
    id VARCHAR(64) PRIMARY KEY,
    start_date VARCHAR(10) NOT NULL,
    end_date VARCHAR(10) NOT NULL,
    month_id VARCHAR(10) NOT NULL,
    prompt TEXT NOT NULL,
    word_count INTEGER NOT NULL DEFAULT 0,
    goals TEXT DEFAULT '',
    aastu_commitments TEXT DEFAULT '',
    deep_work_targets TEXT DEFAULT '',
    constraints TEXT DEFAULT '',
    outcomes TEXT DEFAULT '',
    ai_weekly_report TEXT,
    status VARCHAR(20) DEFAULT 'active',
    completion_percentage NUMERIC(5,2) DEFAULT 0,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_weekly_plans_server_seq ON weekly_plans (server_seq);

-- 8. Monthly Plans Table
CREATE TABLE IF NOT EXISTS monthly_plans (
    id VARCHAR(64) PRIMARY KEY,
    month VARCHAR(10) NOT NULL,
    title TEXT NOT NULL,
    prompt TEXT DEFAULT '',
    academic_priorities TEXT DEFAULT '',
    editing_targets TEXT DEFAULT '',
    commitments TEXT DEFAULT '',
    deliverables TEXT DEFAULT '',
    goals JSONB DEFAULT '[]'::jsonb,
    completion_percentage NUMERIC(5,2) DEFAULT 0,
    status VARCHAR(20) DEFAULT 'active',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    server_seq BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_monthly_plans_server_seq ON monthly_plans (server_seq);

-- 9. AI Conversations Table (Cross-device PC ↔ Phone sync & permanent history)
CREATE TABLE IF NOT EXISTS ai_conversations (
    id VARCHAR(128) PRIMARY KEY,
    assistant VARCHAR(32) NOT NULL DEFAULT 'sams_ai',
    title TEXT NOT NULL,
    user_id VARCHAR(64) NOT NULL DEFAULT 'owner',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    data JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_assistant ON ai_conversations(assistant, user_id);

-- 10. AI Messages Table
CREATE TABLE IF NOT EXISTS ai_messages (
    id VARCHAR(128) PRIMARY KEY,
    conversation_id VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL,
    content TEXT NOT NULL,
    timestamp BIGINT NOT NULL,
    provider VARCHAR(64),
    actions JSONB DEFAULT '[]'::jsonb,
    user_id VARCHAR(64) NOT NULL DEFAULT 'owner'
);

-- Book reading source documents and exact page-aware extracted text.
CREATE TABLE IF NOT EXISTS books (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  data JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_user_updated ON books(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS book_pages (
  book_id VARCHAR(64) NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL,
  pdf_page INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  method VARCHAR(16) NOT NULL,
  confidence NUMERIC(5,2),
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_review BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by_user BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (book_id, pdf_page)
);
CREATE INDEX IF NOT EXISTS idx_book_pages_owner ON book_pages(user_id, book_id, pdf_page);

CREATE TABLE IF NOT EXISTS book_assignments (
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
);
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS scheduled_delivery_at BIGINT;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(24) NOT NULL DEFAULT 'pending';
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS has_content BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS next_retry_at BIGINT;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS telegram_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivered_at BIGINT;
ALTER TABLE book_assignments ADD COLUMN IF NOT EXISTS delivery_uncertain BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_book_assignments_owner_date ON book_assignments(user_id, book_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_book_assignments_delivery_queue ON book_assignments(delivery_status, scheduled_delivery_at);
CREATE INDEX IF NOT EXISTS idx_book_assignments_retry_queue ON book_assignments(delivery_status, next_retry_at);

CREATE TABLE IF NOT EXISTS book_publish_settings (
  user_id VARCHAR(64) PRIMARY KEY,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);

-- Persistent Telegram delivery attempt audit logs
CREATE TABLE IF NOT EXISTS telegram_delivery_logs (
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
);
CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_created ON telegram_delivery_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_lesson ON telegram_delivery_logs(lesson_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_delivery_logs_course ON telegram_delivery_logs(course_id, created_at DESC);

-- Distributed scheduler execution lock and heartbeat status
CREATE TABLE IF NOT EXISTS scheduler_locks (
  lock_key VARCHAR(64) PRIMARY KEY,
  owner_id VARCHAR(128) NOT NULL,
  acquired_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_tick_at BIGINT,
  last_successful_tick_at BIGINT,
  last_tick_duration_ms INTEGER,
  last_error TEXT
);
ALTER TABLE scheduler_locks ADD COLUMN IF NOT EXISTS last_successful_tick_at BIGINT;

-- Safe cleanup of obsolete Telegram poll-mapping table (quizzes are website-only)
DROP TABLE IF EXISTS book_quiz_poll_map;

CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages(conversation_id);

-- Assign sync cursors under a transaction lock so sequence order matches commit order.
ALTER TABLE sections ALTER COLUMN server_seq DROP DEFAULT;
ALTER TABLE tasks ALTER COLUMN server_seq DROP DEFAULT;
ALTER TABLE time_logs ALTER COLUMN server_seq DROP DEFAULT;
ALTER TABLE days ALTER COLUMN server_seq DROP DEFAULT;
ALTER TABLE weekly_plans ALTER COLUMN server_seq DROP DEFAULT;
ALTER TABLE monthly_plans ALTER COLUMN server_seq DROP DEFAULT;

CREATE OR REPLACE FUNCTION assign_server_seq_with_lock() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(913741615);
  NEW.server_seq := nextval('server_seq');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE table_name TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(913741615);
  FOREACH table_name IN ARRAY ARRAY['sections', 'tasks', 'time_logs', 'days', 'weekly_plans', 'monthly_plans'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = to_regclass(table_name)
        AND tgname = table_name || '_server_seq_guard'
        AND NOT tgisinternal
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION assign_server_seq_with_lock()',
        table_name || '_server_seq_guard',
        table_name
      );
    END IF;
  END LOOP;
END;
$$;
