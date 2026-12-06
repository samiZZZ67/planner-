import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDb } from './neon';
import type { BookAssignmentRecord, BookRecord, BookPageRecord } from '../books/types';
import { formatTelegramMessage, splitTelegramHtml, sanitizeUtf8, truncateUnicode, escapeTelegramHtml, escapeTelegramAttr } from './telegramFormatter';
import type { EnrichedReadingContent } from './sources/enrichment';
import { orderCompleteAssignmentPages } from './books/sourceCoverage';
import {
  callTelegramBotApi,
  getConfiguredChannelCredentials,
  redactBotToken,
  sendDocument,
  sendMessage,
  splitTelegramMessageText,
  TelegramClientError,
  verifyTelegramChannel,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  type InlineKeyboardButton,
  type TelegramChannelVerification,
} from './telegram/client';
import {
  claimLessonForSending,
  deriveCanonicalDeliveryState,
  ensureDeliveryQueueSchema,
  listDeliveryLogs,
  markLessonDelivered,
  markLessonFailed,
  recordDeliveryLog,
  type DeliveryTriggerType,
  type TelegramDeliveryLogEntry,
} from './telegram/deliveryQueue';
import { findBookAssignmentById, updateBookAssignment } from './bookAssignments';

export { formatTelegramMessage, splitTelegramHtml, stripHtml, sanitizeUtf8, sanitizePayload, truncateUnicode, sanitizeJsonPayloadString } from './telegramFormatter';
export { researchReadingEnrichment, type EnrichedReadingContent } from './sources/enrichment';
export { TelegramClientError, redactBotToken, verifyTelegramChannel, type InlineKeyboardButton, type TelegramChannelVerification };

export type TelegramDeliveryStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'uncertain';
export interface TelegramMarkdownFile {
  filename: string;
  content: string;
}

export interface TelegramDeliveryRecord {
  id: string;
  userId: string;
  bookId: string;
  assignmentId: string;
  status: TelegramDeliveryStatus;
  messageParts: string[];
  nextPart: number;
  markdownFiles?: TelegramMarkdownFile[];
  nextMarkdownFile?: number;
  telegramMessageIds: number[];
  channel?: string;
  bot?: string;
  lastError: string;
  safeToRetry: boolean;
  retryAfterAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TelegramSendReceipt {
  id: string;
  userId: string;
  status: 'sent' | 'uncertain' | 'failed';
  channel: string;
  chatId: string;
  messageId: number | null;
  detail: string;
  createdAt: number;
}

const DATA_ROOT = process.env.BOOK_DATA_DIR?.trim() || path.join(process.cwd(), '.data');
const SEND_RECEIPTS_PATH = path.join(DATA_ROOT, 'telegram-send-receipts.json');
const ASSIGNMENTS_PATH = path.join(DATA_ROOT, 'book-assignments.json');
let schemaReady: Promise<void> | null = null;

export function getAppOrigin(): string {
  const moonAppUrl = process.env.MOON_APP_URL?.trim();
  if (moonAppUrl) {
    return (moonAppUrl.startsWith('http') ? moonAppUrl : `https://${moonAppUrl}`).replace(/\/+$/, '');
  }

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    return (appUrl.startsWith('http') ? appUrl : `https://${appUrl}`).replace(/\/+$/, '');
  }

  const clientUrl = process.env.CLIENT_URL?.split(',')[0]?.trim();
  if (clientUrl && clientUrl !== '*') {
    return clientUrl.replace(/\/+$/, '');
  }

  const renderExternal = process.env.RENDER_EXTERNAL_URL?.trim();
  if (renderExternal) {
    return (renderExternal.startsWith('http') ? renderExternal : `https://${renderExternal}`).replace(/\/+$/, '');
  }

  const renderHost = process.env.RENDER_EXTERNAL_HOSTNAME?.trim();
  if (renderHost) {
    return `https://${renderHost}`.replace(/\/+$/, '');
  }

  const publicAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (publicAppUrl) {
    return (publicAppUrl.startsWith('http') ? publicAppUrl : `https://${publicAppUrl}`).replace(/\/+$/, '');
  }

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    return (vercelUrl.startsWith('http') ? vercelUrl : `https://${vercelUrl}`).replace(/\/+$/, '');
  }

  const publicApiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (publicApiUrl) {
    return (publicApiUrl.startsWith('http') ? publicApiUrl : `https://${publicApiUrl}`).replace(/\/+$/, '');
  }

  return 'https://your-planner-app.vercel.app';
}

/** Resolve the stable browser origin used for links sent to readers. */
export function getQuizAppOrigin(): string {
  const candidates = [
    process.env.NEXT_PUBLIC_APP_URL?.trim(),
    ...(process.env.CLIENT_URL || '').split(',').map(value => value.trim()),
  ].filter((value): value is string => typeof value === 'string' && value.length > 0 && value !== '*' && !value.includes('*'));

  for (const candidate of candidates) {
    try {
      const url = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return `${url.protocol}//${url.host}`;
      }
    } catch {
      // Ignore malformed or wildcard-only origins and try the next configured origin.
    }
  }

  return getAppOrigin();
}

export function getTelegramMiniAppUrl(): string {
  const configuredUrl = process.env.TELEGRAM_MINI_APP_URL?.trim();
  const appUrl = configuredUrl || `${getAppOrigin()}/mini-app`;
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new Error('Telegram Mini App URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Telegram Mini App URL must use HTTPS.');
  }
  return parsed.toString();
}

let miniAppMenuConfiguredUrl = '';

export async function configureTelegramMiniAppMenuButton(): Promise<void> {
  const url = getTelegramMiniAppUrl();
  if (miniAppMenuConfiguredUrl === url) return;
  await telegramCall<boolean>('setChatMenuButton', {
    menu_button: {
      type: 'web_app',
      text: "Sam's AI",
      web_app: { url },
    },
  });
  miniAppMenuConfiguredUrl = url;
}

export async function sendTelegramMiniAppLaunchMessage(chatId: string | number): Promise<{ message_id: number }> {
  const url = getTelegramMiniAppUrl();
  return sendTelegramMessageWithKeyboard(
    String(chatId),
    'Open Sam’s AI to chat and manage your Planner tasks.',
    [[{ text: "Open Sam's AI", web_app: { url } }]],
  );
}

function readSendReceipts(): TelegramSendReceipt[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(SEND_RECEIPTS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveSendReceipt(receipt: TelegramSendReceipt) {
  try {
    const sql = getDb();
    if (sql) {
      await ensureSchema(sql);
      await sql`INSERT INTO telegram_manual_sends (id, user_id, status, data, created_at)
        VALUES (${receipt.id}, ${receipt.userId}, ${receipt.status}, ${JSON.stringify(receipt)}::jsonb, ${receipt.createdAt})`;
    }
    const records = readSendReceipts();
    records.push(receipt);
    fs.mkdirSync(path.dirname(SEND_RECEIPTS_PATH), { recursive: true });
    const temp = `${SEND_RECEIPTS_PATH}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(records.slice(-500), null, 2), 'utf8');
    try {
      fs.renameSync(temp, SEND_RECEIPTS_PATH);
    } catch {
      fs.copyFileSync(temp, SEND_RECEIPTS_PATH);
      try {
        fs.unlinkSync(temp);
      } catch {}
    }
  } catch (error) {
    console.error('[Telegram] Could not save the direct-send receipt:', error);
  }
}

interface TelegramRuntimeConfig {
  botToken?: string;
  channelId?: string;
}

function getMissingTelegramConfigError(): Error {
  return new TelegramClientError(
    'Telegram is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID (or TELEGRAM_CHAT_ID) on the backend service.',
    { category: 'permanent', description: 'TELEGRAM_NOT_CONFIGURED' },
  );
}

let runtimeTelegramConfig: TelegramRuntimeConfig = {};
let telegramDbLoaded = false;
let telegramDbLoadingPromise: Promise<void> | null = null;

async function ensureSchema(sql: NonNullable<ReturnType<typeof getDb>>) {
  if (!schemaReady) {
    schemaReady = ensureDeliveryQueueSchema(sql)
      .then(async () => {
        await sql`CREATE TABLE IF NOT EXISTS telegram_manual_sends (
          id VARCHAR(64) PRIMARY KEY,
          user_id VARCHAR(64) NOT NULL,
          status VARCHAR(20) NOT NULL,
          data JSONB NOT NULL,
          created_at BIGINT NOT NULL
        )`;
        await sql`CREATE INDEX IF NOT EXISTS idx_telegram_manual_sends_owner ON telegram_manual_sends(user_id, created_at DESC)`;
        await sql`CREATE TABLE IF NOT EXISTS telegram_settings (
          key VARCHAR(64) PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at BIGINT NOT NULL
        )`;
      })
      .catch(error => {
        schemaReady = null;
        throw error;
      });
  }
  await schemaReady;
}

export async function loadTelegramConfigFromDb(): Promise<void> {
  if (process.env.VITEST) return;
  const sql = getDb();
  if (!sql) return;
  if (telegramDbLoaded) return;
  if (telegramDbLoadingPromise) return telegramDbLoadingPromise;

  telegramDbLoadingPromise = (async () => {
    try {
      await ensureSchema(sql);
      const rows = await sql`SELECT key, value FROM telegram_settings`;
      let dbToken: string | undefined;
      let dbChannelId: string | undefined;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row.key === 'telegram_bot_token' && typeof row.value === 'string' && row.value.trim()) {
            dbToken = row.value.trim();
          }
          if (row.key === 'telegram_channel_id' && typeof row.value === 'string' && row.value.trim()) {
            dbChannelId = row.value.trim();
          }
          if (!dbChannelId && row.key === 'telegram_chat_id' && typeof row.value === 'string' && row.value.trim()) {
            dbChannelId = row.value.trim();
          }
        }
      }

      const envCreds = getConfiguredChannelCredentials();
      runtimeTelegramConfig = {
        botToken: envCreds.botToken || dbToken || runtimeTelegramConfig.botToken,
        channelId: envCreds.channelId || dbChannelId || runtimeTelegramConfig.channelId,
      };
      telegramDbLoaded = true;
    } catch (err) {
      console.error('[Telegram] Failed to load settings from DB:', err);
    } finally {
      telegramDbLoadingPromise = null;
    }
  })();

  return telegramDbLoadingPromise;
}

export async function setTelegramRuntimeConfig(update: {
  botToken?: string;
  channelId?: string;
  chatId?: string;
}): Promise<void> {
  const nextChannel = update.channelId ?? update.chatId;
  if (update.botToken !== undefined && update.botToken.trim()) {
    runtimeTelegramConfig.botToken = update.botToken.trim();
  }
  if (nextChannel !== undefined && nextChannel.trim()) {
    runtimeTelegramConfig.channelId = nextChannel.trim();
  }
  if (process.env.VITEST) return;
  const sql = getDb();
  if (!sql) return;

  try {
    await ensureSchema(sql);
    const now = Date.now();
    if (update.botToken !== undefined && update.botToken.trim()) {
      await sql`
        INSERT INTO telegram_settings (key, value, updated_at)
        VALUES ('telegram_bot_token', ${update.botToken.trim()}, ${now})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
      `;
    }
    if (nextChannel !== undefined && nextChannel.trim()) {
      await sql`
        INSERT INTO telegram_settings (key, value, updated_at)
        VALUES ('telegram_channel_id', ${nextChannel.trim()}, ${now})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
      `;
    }
  } catch (err) {
    console.error('[Telegram] Failed to persist settings to DB:', err);
  }
}

export function getEffectiveChannelCredentials(): { botToken?: string; channelId?: string } {
  const envCreds = getConfiguredChannelCredentials();
  if (process.env.VITEST) {
    return {
      botToken: envCreds.botToken || runtimeTelegramConfig.botToken,
      channelId: envCreds.channelId || runtimeTelegramConfig.channelId,
    };
  }
  return {
    botToken: envCreds.botToken || runtimeTelegramConfig.botToken,
    channelId: envCreds.channelId || runtimeTelegramConfig.channelId,
  };
}

export function isTelegramConfigured(): boolean {
  try {
    const { token, chatId } = envConfig();
    return Boolean(token && chatId);
  } catch {
    return false;
  }
}

export function envConfig() {
  const creds = getEffectiveChannelCredentials();
  if (!creds.botToken || !creds.channelId) {
    throw getMissingTelegramConfigError();
  }
  return { token: creds.botToken, chatId: creds.channelId };
}

export async function getTelegramBotToken(): Promise<string> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  if (!botToken) {
    throw getMissingTelegramConfigError();
  }
  return botToken;
}

async function telegramCall<T>(method: string, payload?: unknown): Promise<T> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  if (!botToken) {
    throw getMissingTelegramConfigError();
  }
  return callTelegramBotApi<T>(method, {
    botToken,
    jsonBody: payload,
    mutatingSend: method === 'sendMessage',
  });
}

export async function checkTelegramChannel(): Promise<TelegramChannelVerification> {
  await loadTelegramConfigFromDb();
  const creds = getEffectiveChannelCredentials();
  const verification = await verifyTelegramChannel({
    botToken: creds.botToken,
    channelId: creds.channelId,
  });
  if (!verification.ok && verification.errorCode !== 'NOT_A_CHANNEL' && verification.errorCode !== 'BOT_NOT_ADMIN' && verification.errorCode !== 'MISSING_POST_PERMISSION') {
    throw new TelegramClientError(verification.diagnostic, {
      category: verification.errorCategory || 'temporary',
      retryAfterSeconds: verification.retryAfterSeconds ?? null,
      description: verification.errorCode || verification.message,
    });
  }
  return verification;
}

export async function sendTelegramMessageWithFallback(
  chatId: string,
  formattedText: string,
  disableWebPagePreview = true,
): Promise<{ message_id: number }> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  const res = await sendMessage({
    chatId,
    botToken,
    text: formattedText,
    parseMode: 'HTML',
    disableWebPagePreview,
    maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
  });
  return { message_id: res.primaryMessageId };
}

/** Send unformatted Telegram text without HTML parsing or markup interpretation. */
export async function sendTelegramPlainText(
  chatId: string | number,
  text: string,
  disableWebPagePreview = true,
): Promise<{ message_id: number }> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  const res = await sendMessage({
    chatId: String(chatId),
    botToken,
    text,
    disableWebPagePreview,
    maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
  });
  return { message_id: res.primaryMessageId };
}

export async function sendTelegramPlainTextWithKeyboard(
  chatId: string | number,
  text: string,
  keyboard: InlineKeyboardButton[][],
  disableWebPagePreview = true,
): Promise<{ message_id: number }> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  const res = await sendMessage({
    chatId: String(chatId),
    botToken,
    text,
    disableWebPagePreview,
    replyMarkup: { inline_keyboard: keyboard },
    maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
  });
  return { message_id: res.primaryMessageId };
}

const MAX_TELEGRAM_BOOK_TITLE_SEGMENT = 72;

/** Format the outgoing Telegram attachment filename as `[BookTitle][DayNumber].md`. */
export function formatTelegramBookDocumentFilename(bookTitle: string, dayNumber: number): string {
  const normalizedTitle = sanitizeUtf8(bookTitle || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '');
  const asciiWords = normalizedTitle.match(/[A-Za-z0-9]+/g);
  const compactTitle = asciiWords && asciiWords.length > 0
    ? asciiWords.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('')
    : normalizedTitle.replace(/[\\/:*?"<>|\s.,;!@#$%^&*()+=[\]{}~-]+/g, '');
  const safeBase = (compactTitle || 'Book').slice(0, MAX_TELEGRAM_BOOK_TITLE_SEGMENT) || 'Book';
  const safeDay = Number.isFinite(dayNumber) && dayNumber > 0 ? Math.trunc(dayNumber) : 1;
  return `${safeBase}${safeDay}.md`;
}

export async function sendTelegramMarkdownDocument(
  chatId: string | number,
  filename: string,
  content: string,
): Promise<{ message_id: number }> {
  await loadTelegramConfigFromDb();
  const bytes = new TextEncoder().encode(content);
  if (!filename.toLowerCase().endsWith('.md')) {
    throw new TelegramClientError('Telegram book exports must use the .md extension.', {
      category: 'permanent',
      description: 'INVALID_EXTENSION',
    });
  }
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_MARKDOWN_DOCUMENT_BYTES) {
    throw new TelegramClientError('The Markdown export is empty or exceeds Telegram’s document size limit.', {
      category: 'permanent',
      description: 'DOCUMENT_SIZE_INVALID',
    });
  }
  const { botToken } = getEffectiveChannelCredentials();
  const res = await sendDocument({
    chatId: String(chatId),
    botToken,
    filename,
    content,
    contentType: 'text/markdown; charset=utf-8',
  });
  return { message_id: res.messageId };
}

export async function sendTelegramMessageWithKeyboard(
  chatId: string,
  formattedText: string,
  keyboard: InlineKeyboardButton[][],
  disableWebPagePreview = true,
): Promise<{ message_id: number }> {
  await loadTelegramConfigFromDb();
  const { botToken } = getEffectiveChannelCredentials();
  const res = await sendMessage({
    chatId,
    botToken,
    text: formattedText,
    parseMode: 'HTML',
    disableWebPagePreview,
    replyMarkup: { inline_keyboard: keyboard },
    maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
  });
  return { message_id: res.primaryMessageId };
}

export async function answerTelegramCallback(
  callbackQueryId: string,
  text?: string,
  showAlert = false,
): Promise<boolean> {
  try {
    await telegramCall<boolean>('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text: text ? text.slice(0, 200) : undefined,
      show_alert: showAlert,
    });
    return true;
  } catch (err) {
    console.warn('[Telegram] Could not answer callback query:', err);
    return false;
  }
}

export async function setTelegramWebhook(url: string, secretToken?: string): Promise<{ ok: boolean; description?: string }> {
  try {
    const res = await telegramCall<boolean>('setWebhook', {
      url,
      secret_token: secretToken,
      allowed_updates: ['callback_query', 'message'],
    });
    return { ok: Boolean(res) };
  } catch (err: unknown) {
    return { ok: false, description: err instanceof Error ? err.message : 'Failed to set webhook' };
  }
}

export async function getTelegramWebhookInfo(): Promise<Record<string, unknown>> {
  try {
    return await telegramCall<Record<string, unknown>>('getWebhookInfo');
  } catch (err: unknown) {
    return {
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
      last_error_message: err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

export async function deleteTelegramWebhook(): Promise<boolean> {
  try {
    return await telegramCall<boolean>('deleteWebhook');
  } catch (err) {
    console.warn('[Telegram] deleteWebhook failed:', err);
    return false;
  }
}

export interface TelegramSendTextResult {
  channel: string;
  messageId: number;
  receiptId: string;
  messageIds?: number[];
}

export async function sendTelegramTextToChannel(
  text: string,
  userId = 'owner',
  logMeta?: {
    courseId?: string | null;
    lessonId?: string | null;
    triggerType?: DeliveryTriggerType;
    skipFailureLog?: boolean;
  },
): Promise<TelegramSendTextResult> {
  if (!text.trim()) throw new Error('Type a message before sending it.');
  const startedAt = Date.now();
  const connection = await checkTelegramChannel();
  if (!connection.canPost || !connection.channel) {
    throw new TelegramClientError(connection.diagnostic || connection.message, {
      category: 'permanent',
      description: connection.errorCode || 'CANNOT_POST',
    });
  }
  const { token, chatId } = envConfig();
  const formatted = formatTelegramMessage(text);
  const parts = splitTelegramHtml(formatted, 3900);

  const receiptBase = { id: randomUUID(), userId, channel: connection.channel.title, chatId, createdAt: Date.now() };
  const sentIds: number[] = [];
  try {
    for (const part of parts) {
      const sent = await sendMessage({
        chatId,
        botToken: token,
        text: part,
        parseMode: 'HTML',
        disableWebPagePreview: true,
        maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
      });
      sentIds.push(...sent.messageIds);
    }
    const primaryMessageId = sentIds[0] ?? 0;
    await saveSendReceipt({
      ...receiptBase,
      status: 'sent',
      messageId: primaryMessageId,
      detail: `Telegram API accepted ${sentIds.length} message part(s). Message ID(s): ${sentIds.join(', ')}`,
    });
    await recordDeliveryLog({
      userId,
      courseId: logMeta?.courseId ?? null,
      lessonId: logMeta?.lessonId ?? null,
      triggerType: logMeta?.triggerType ?? 'direct_send',
      attemptNumber: 1,
      deliveryResult: 'delivered',
      telegramMessageIds: sentIds,
      errorCode: null,
      errorDetails: null,
      isPermanentError: false,
      retryAfterSeconds: null,
      durationMs: Date.now() - startedAt,
    });
    return {
      channel: connection.channel.title,
      messageId: primaryMessageId,
      receiptId: receiptBase.id,
      messageIds: sentIds,
    };
  } catch (error) {
    const err = error as TelegramClientError & { uncertain?: boolean; retryAfter?: number; messageIds?: number[] };
    const collected = err.partialMessageIds?.length ? [...sentIds, ...err.partialMessageIds] : sentIds;
    const uncertain = Boolean(err.isUncertain || err.uncertain || collected.length > 0);
    const detail = redactBotToken(
      collected.length > 0
        ? `${err.message} Already accepted Telegram message ID(s): ${collected.join(', ')}`
        : err.message,
      token,
    );
    await saveSendReceipt({
      ...receiptBase,
      status: uncertain ? 'uncertain' : 'failed',
      messageId: collected[0] ?? null,
      detail,
    });
    if (!logMeta?.skipFailureLog) {
      await recordDeliveryLog({
        userId,
        courseId: logMeta?.courseId ?? null,
        lessonId: logMeta?.lessonId ?? null,
        triggerType: logMeta?.triggerType ?? 'direct_send',
        attemptNumber: 1,
        deliveryResult: uncertain ? 'uncertain' : 'failed',
        telegramMessageIds: collected,
        errorCode: err.category?.toUpperCase() || 'SEND_FAILED',
        errorDetails: detail,
        isPermanentError: Boolean(err.isPermanent),
        retryAfterSeconds: err.retryAfterSeconds ?? err.retryAfter ?? null,
        durationMs: Date.now() - startedAt,
      });
    }
    throw new TelegramClientError(detail, {
      category: err.category || (uncertain ? 'temporary' : 'permanent'),
      isUncertain: uncertain,
      retryAfterSeconds: err.retryAfterSeconds ?? err.retryAfter ?? null,
      partialMessageIds: collected,
      cause: err,
    });
  }
}

export async function listRecentTelegramSends(userId: string, limit = 10): Promise<TelegramSendReceipt[]> {
  const sql = getDb();
  if (sql) {
    await ensureSchema(sql);
    const rows = await sql`SELECT data FROM telegram_manual_sends WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT ${limit}`;
    return rows.map((row: Record<string, unknown>) => row.data as TelegramSendReceipt);
  }
  return readSendReceipts().filter(item => item.userId === userId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
}

export async function sendTelegramMediaToChannel(text: string, media: File) {
  if (text.length > 1024) throw new Error('Telegram captions are limited to 1,024 characters.');
  const name = media.name.toLowerCase();
  const imageType = ['image/jpeg', 'image/png', 'image/webp'].includes(media.type);
  const voiceType = (
    (media.type === 'audio/ogg' || media.type === 'application/ogg') && name.endsWith('.ogg')
  ) || (media.type === 'audio/mpeg' && name.endsWith('.mp3'))
    || (['audio/mp4', 'audio/x-m4a', 'audio/m4a'].includes(media.type) && name.endsWith('.m4a'));
  const kind = imageType ? 'photo' : voiceType ? 'voice' : null;
  const maxBytes = kind === 'photo' ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
  if (!kind) throw new Error('Choose a JPEG, PNG, or WebP image, or an OGG/Opus, MP3, or M4A voice file.');
  if (media.size <= 0 || media.size > maxBytes) {
    throw new Error(kind === 'photo' ? 'Images must be 10 MB or smaller.' : 'Voice files must be 50 MB or smaller.');
  }

  const connection = await checkTelegramChannel();
  if (!connection.canPost || !connection.channel) {
    throw new TelegramClientError(connection.diagnostic || connection.message, {
      category: 'permanent',
      description: connection.errorCode || 'CANNOT_POST',
    });
  }
  const { token, chatId } = envConfig();
  const form = new FormData();
  form.set('chat_id', chatId);
  form.set(kind === 'photo' ? 'photo' : 'voice', media, media.name);
  if (text) form.set('caption', truncateUnicode(text, 1024));

  const res = await callTelegramBotApi<{ message_id?: number }>(kind === 'photo' ? 'sendPhoto' : 'sendVoice', {
    botToken: token,
    formData: form,
    mutatingSend: true,
  });
  return { channel: connection.channel.title, messageId: res.message_id, kind };
}

export function splitTelegramText(text: string, max = 3900): string[] {
  const parts = splitTelegramMessageText(text, max);
  return parts.length ? parts : [''];
}

const MAX_MARKDOWN_DOCUMENT_BYTES = 40 * 1024 * 1024;

/** Build one complete dayN.md with verbatim source content first, followed by Post-Reading Analysis. */
export function createLearningDocumentMarkdownFile(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  postReadingAnalysis: string,
): TelegramMarkdownFile {
  const orderedPages = orderCompleteAssignmentPages(assignment, pages);
  const originalPages = orderedPages.map(page => {
    const pageText = sanitizeUtf8(page.text || '').trim();
    const body = pageText || '*(No extractable text was found on this page; it may be blank or visual-only.)*';
    return `### [PDF Page ${page.pdfPage}]\n\n${body}`;
  }).join('\n\n---\n\n');
  const content = [
    '# Reading Information',
    [
      `- **Book:** ${sanitizeUtf8(book.title)}`,
      `- **Author:** ${sanitizeUtf8(book.author || 'Not listed in the book record')}`,
      `- **Reading Day:** Day ${assignment.dayNumber}`,
      `- **PDF Pages:** ${assignment.startPdfPage}–${assignment.endPdfPage}`,
    ].join('\n'),
    '---',
    '# Original Content',
    originalPages,
    '---',
    '# Post-Reading Analysis',
    sanitizeUtf8(postReadingAnalysis).trim(),
  ].join('\n\n').trim() + '\n';
  if (/\/quiz\?assignmentId=/i.test(content)) {
    throw new Error('The learning document contains a quiz URL. Keep the quiz link in its separate Telegram message.');
  }
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes <= 0 || bytes > MAX_MARKDOWN_DOCUMENT_BYTES) {
    throw new Error('The complete learning document is empty or exceeds Telegram’s Markdown document size limit.');
  }
  return { filename: `day${assignment.dayNumber}.md`, content };
}

function formatTelegramQuizLink(assignment: BookAssignmentRecord): string {
  const quizUrl = `${getQuizAppOrigin()}/quiz?assignmentId=${encodeURIComponent(assignment.id)}`;
  return `Quiz for Day ${assignment.dayNumber}: ${quizUrl}`;
}

async function createAssignmentLearningDocument(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
): Promise<TelegramMarkdownFile> {
  const { generatePostReadingAnalysis } = await import('./books/learningContent');
  const analysis = await generatePostReadingAnalysis({
    userId: book.userId,
    book,
    assignment,
    pages,
    previousAssignment,
  });
  const file = createLearningDocumentMarkdownFile(book, assignment, pages, analysis);
  if (!process.env.VITEST) {
    try {
      const exportDir = path.join(DATA_ROOT, 'books', book.id);
      fs.mkdirSync(exportDir, { recursive: true });
      fs.writeFileSync(path.join(exportDir, file.filename), file.content, 'utf8');
    } catch (saveErr) {
      console.warn('[Telegram] Could not save dayN.md export to disk:', saveErr);
    }
  }
  return file;
}

function buildAssignmentTelegramContent(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
  enrichment?: EnrichedReadingContent,
  requireApproved = false,
  includeOriginalText = true,
): string[] {
  if (requireApproved && (assignment.status !== 'approved' || !assignment.studyNotes)) {
    throw new Error('Only assignments with approved study notes can be published.');
  }
  const orderedPages = orderCompleteAssignmentPages(assignment, pages);
  const notes = assignment.studyNotes;
  const learning = assignment.learningPackage;
  const original = orderedPages.map(page => {
    const rawText = page.text || '';
    return !rawText.trim()
      ? `<b>[PDF Page ${page.pdfPage}: Blank or Illustration Page]</b>\n(No extractable text was found on this page; it may be blank or visual-only.)`
      : `<b>[PDF Page ${page.pdfPage}]</b>\n${escapeTelegramHtml(sanitizeUtf8(rawText))}`;
  });
  const summary = learning?.summary || notes?.summary || 'Study materials have not been generated for this unit.';
  const concepts = learning?.keyConcepts || notes?.keyConcepts || assignment.concepts.map(item => item.title);
  const definitions = learning?.definitions || notes?.definitions || [];
  const connection = learning?.previousUnitConnection?.explanation
    ? `${learning.previousUnitConnection.previousTitle || 'Previous unit'}: ${learning.previousUnitConnection.explanation}`
    : previousAssignment?.studyNotes
      ? `Yesterday's takeaway: ${previousAssignment.studyNotes.summary}\nToday builds on: ${(assignment.concepts || []).map(item => item.title).join(', ')}`
      : 'This is the first delivered study unit for this book.';
  const examples = learning?.realLifeExamples?.length
    ? learning.realLifeExamples.map(item => {
        const source = item.sourceUrl?.startsWith('http')
          ? `<a href="${escapeTelegramAttr(item.sourceUrl)}">${escapeTelegramHtml(item.sourceTitle || 'Source')}</a>`
          : escapeTelegramHtml(item.sourceDisclosure || item.attribution);
        return `<b>${escapeTelegramHtml(item.title)}</b>\n${escapeTelegramHtml(item.situation)}\n<i>Connection:</i> ${escapeTelegramHtml(item.connection)}${item.lesson ? `\n<i>Lesson:</i> ${escapeTelegramHtml(item.lesson)}` : ''}\n<i>Source:</i> ${source}`;
      }).join('\n\n')
    : enrichment?.realLifeExamples?.length
      ? enrichment.realLifeExamples.map(item => `<b>${escapeTelegramHtml(item.title)}</b>\n${escapeTelegramHtml(item.situation)}\n<i>Connection:</i> ${escapeTelegramHtml(item.connection)}\n<i>Source:</i> ${item.sourceUrl.startsWith('http') ? `<a href="${escapeTelegramAttr(item.sourceUrl)}">${escapeTelegramHtml(item.sourceTitle)}</a>` : escapeTelegramHtml(item.sourceTitle)} (${escapeTelegramHtml(item.attribution)})`).join('\n\n')
      : notes?.example?.situation
        ? `${escapeTelegramHtml(notes.example.situation)}\n${escapeTelegramHtml(notes.example.conceptInAction)}\n<i>Lesson:</i> ${escapeTelegramHtml(notes.example.lesson)}\n<i>Source:</i> ${escapeTelegramHtml(notes.example.sourceDisclosure)}`
        : 'No example was available for this unit.';
  const quotes = learning?.quotes?.length
    ? learning.quotes.map(item => `<i>"${escapeTelegramHtml(item.text)}"</i> (PDF p. ${item.pdfPage})`).join('\n')
    : enrichment?.quotes?.length
      ? enrichment.quotes.map(item => `<i>"${escapeTelegramHtml(item.quote)}"</i> - <b>${escapeTelegramHtml(item.author)}</b> (${escapeTelegramHtml(item.attribution)})${item.sourceUrl ? ` <a href="${escapeTelegramAttr(item.sourceUrl)}">Source</a>` : ''}`).join('\n')
      : 'No verified quotation was found in the extracted source for this unit.';
  const quizUrl = `${getQuizAppOrigin() || 'http://localhost:3000'}/quiz?assignmentId=${encodeURIComponent(assignment.id)}`;
  const content = [
    `<b>${escapeTelegramHtml(book.title)}${book.author ? ` - ${escapeTelegramHtml(book.author)}` : ''}</b>\n${requireApproved ? 'Approved reading assignment' : `Reading Load Plan \u00b7 Day ${assignment.dayNumber} (${assignment.scheduledDate})`}\n${requireApproved ? `PDF pages ${assignment.startPdfPage}\u2013${assignment.endPdfPage}` : `PDF Pages: ${assignment.startPdfPage}\u2013${assignment.endPdfPage}`}`,
    ...(includeOriginalText ? ['<b>1. Original Extracted Text</b>', ...original] : []),
    `<b>2. Study Summary</b>\n${escapeTelegramHtml(sanitizeUtf8(summary))}${concepts.length ? `\n\n<b>Key Concepts</b>\n${concepts.map(item => `\u25AA ${escapeTelegramHtml(item)}`).join('\n')}` : ''}`,
    `<b>3. Definitions</b>\n${definitions.length ? definitions.map(item => `\u25AA ${escapeTelegramHtml(item.term)} (PDF p. ${item.pdfPage}): ${escapeTelegramHtml(item.explanation)}`).join('\n') : 'No source-grounded definitions were identified for this unit.'}`,
    `<b>4. Connection to Yesterday's Post</b>\n${escapeTelegramHtml(sanitizeUtf8(connection))}`,
    `<b>5. Real-Life Examples</b>\n${examples}`,
    `<b>6. Quotes</b>\n${quotes}`,
    `<b>7. Website Quiz</b>\n<a href="${escapeTelegramAttr(quizUrl)}">Open this unit's quiz</a>`,
  ];
  if (enrichment?.videos?.length) content.push(`<b>Related Videos:</b>\n${enrichment.videos.map(item => `<a href="${escapeTelegramAttr(item.url)}">${escapeTelegramHtml(item.title)}</a> - ${escapeTelegramHtml(item.channelName)}`).join('\n')}`);
  if (enrichment?.podcasts?.length) content.push(`<b>Related Podcasts:</b>\n${enrichment.podcasts.map(item => `<a href="${escapeTelegramAttr(item.url)}">${escapeTelegramHtml(item.title)}</a> - ${escapeTelegramHtml(item.podcastName)}`).join('\n')}`);
  return content.flatMap(part => splitTelegramText(sanitizeUtf8(part)));
}

export function formatReadingAssignment(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
  enrichment?: EnrichedReadingContent,
  includeOriginalText = true,
): string[] {
  return buildAssignmentTelegramContent(book, assignment, pages, previousAssignment, enrichment, true, includeOriginalText);
}

export function formatLoadPlanPages(
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
  enrichment?: EnrichedReadingContent,
  includeOriginalText = true,
): string[] {
  return buildAssignmentTelegramContent(book, assignment, pages, previousAssignment, enrichment, false, includeOriginalText);
}

function logEntryToDeliveryRecord(log: TelegramDeliveryLogEntry): TelegramDeliveryRecord {
  return {
    id: log.id,
    userId: log.userId,
    bookId: log.courseId || '',
    assignmentId: log.lessonId || '',
    status:
      log.deliveryResult === 'delivered'
        ? 'completed'
        : log.deliveryResult === 'uncertain'
          ? 'uncertain'
          : log.deliveryResult === 'retry_scheduled'
            ? 'failed'
            : 'failed',
    messageParts: [],
    nextPart: 0,
    telegramMessageIds: log.telegramMessageIds,
    lastError: log.errorDetails || '',
    safeToRetry: !log.isPermanentError && log.deliveryResult !== 'uncertain',
    retryAfterAt: log.retryAfterSeconds ? log.createdAt + (log.retryAfterSeconds + 2) * 1000 : null,
    createdAt: log.createdAt,
    updatedAt: log.createdAt,
  };
}

export async function listTelegramDeliveries(userId: string) {
  const logs = await listDeliveryLogs(userId, { limit: 100 });
  return logs.map(logEntryToDeliveryRecord);
}

export async function countUncertainTelegramDeliveries(): Promise<number> {
  const sql = getDb();
  if (sql) {
    await ensureDeliveryQueueSchema(sql);
    const rows = await sql`
      SELECT COUNT(*) AS count FROM book_assignments
      WHERE delivery_uncertain = TRUE AND status <> 'superseded'
    `;
    return Number(rows[0]?.count || 0);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(ASSIGNMENTS_PATH, 'utf8'));
    if (!Array.isArray(raw)) return 0;
    return raw.filter((item: BookAssignmentRecord) => item.status !== 'superseded' && item.deliveryUncertain === true).length;
  } catch {
    return 0;
  }
}

// Local idempotency ledger only used when a standalone caller (like unit tests) invokes publish* directly
// for an assignment not yet persisted in book_assignments.
function readFallbackPublishedAssignment(userId: string, assignmentId: string): BookAssignmentRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(ASSIGNMENTS_PATH, 'utf8'));
    if (!Array.isArray(raw)) return null;
    return (raw as BookAssignmentRecord[]).find(a => a.userId === userId && a.id === assignmentId) || null;
  } catch {
    return null;
  }
}

function saveFallbackAssignmentRecord(record: BookAssignmentRecord): void {
  try {
    fs.mkdirSync(path.dirname(ASSIGNMENTS_PATH), { recursive: true });
    let all: BookAssignmentRecord[] = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(ASSIGNMENTS_PATH, 'utf8'));
      if (Array.isArray(parsed)) all = parsed;
    } catch {}
    const idx = all.findIndex(item => item.id === record.id && item.userId === record.userId);
    if (idx >= 0) all[idx] = record;
    else all.push(record);
    const tmp = `${ASSIGNMENTS_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
    try {
      fs.renameSync(tmp, ASSIGNMENTS_PATH);
    } catch {
      fs.copyFileSync(tmp, ASSIGNMENTS_PATH);
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  } catch {}
}

export interface UnifiedLessonDeliveryResult {
  delivery: TelegramDeliveryRecord;
  channel: string;
  bot: string;
  messageCount: number;
  telegramMessageIds: number[];
}

export async function deliverLessonToChannel(params: {
  userId: string;
  book: BookRecord;
  assignment: BookAssignmentRecord;
  pages: BookPageRecord[];
  previousAssignment?: BookAssignmentRecord;
  triggerType: DeliveryTriggerType;
  requireApproved?: boolean;
  alreadyClaimed?: boolean;
  forceRetryBlockedDelivery?: boolean;
  forceResendCompleted?: boolean;
}): Promise<UnifiedLessonDeliveryResult> {
  const { userId, book, assignment, pages, previousAssignment } = params;
  if (params.requireApproved && (assignment.status !== 'approved' || !assignment.studyNotes)) {
    throw new Error('Only assignments with approved study notes can be published.');
  }

  const startedAt = Date.now();
  const persisted = (await findBookAssignmentById(assignment.id)) || readFallbackPublishedAssignment(userId, assignment.id);
  const existingRecord = persisted && persisted.userId === userId ? persisted : null;
  const existingState = existingRecord ? deriveCanonicalDeliveryState(existingRecord) : 'pending';

  if (existingRecord && existingState === 'delivered' && !params.forceResendCompleted) {
    const existingIds = existingRecord.telegramMessageIds || [];
    return {
      delivery: {
        id: existingRecord.id,
        userId,
        bookId: book.id,
        assignmentId: assignment.id,
        status: 'completed',
        messageParts: [formatTelegramQuizLink(assignment)],
        nextPart: 1,
        telegramMessageIds: existingIds,
        lastError: '',
        safeToRetry: false,
        retryAfterAt: null,
        createdAt: existingRecord.deliveredAt || existingRecord.updatedAt,
        updatedAt: existingRecord.updatedAt,
      },
      channel: 'Configured Telegram channel',
      bot: 'Telegram Bot',
      messageCount: existingIds.length,
      telegramMessageIds: existingIds,
    };
  }

  if (existingRecord?.deliveryUncertain && !params.forceRetryBlockedDelivery) {
    throw Object.assign(
      new TelegramClientError(
        'A previous delivery may have sent this lesson without confirmation. Check Telegram and the delivery record before manually resending.',
        { category: 'permanent', isUncertain: true, partialMessageIds: existingRecord.telegramMessageIds || [] },
      ),
      {
        delivery: {
          id: existingRecord.id,
          userId,
          bookId: book.id,
          assignmentId: assignment.id,
          status: 'uncertain' as const,
          messageParts: [],
          nextPart: 0,
          telegramMessageIds: existingRecord.telegramMessageIds || [],
          lastError: existingRecord.lastDeliveryError || '',
          safeToRetry: false,
          retryAfterAt: null,
          createdAt: existingRecord.updatedAt,
          updatedAt: existingRecord.updatedAt,
        },
      },
    );
  }

  // Acquire atomic DB claim unless caller already atomically claimed (`alreadyClaimed: true`)
  if (existingRecord && !params.alreadyClaimed) {
    const claimed = await claimLessonForSending(existingRecord.id, Date.now(), {
      allowUncertainManualResend: Boolean(params.forceRetryBlockedDelivery),
      allowPendingManual: params.triggerType === 'manual_send' || params.triggerType === 'manual_resend',
    });
    if (!claimed) {
      throw new Error('Another worker is already sending this lesson, or its delivery state cannot be claimed.');
    }
  }

  const attemptNumber = (existingRecord?.retryCount || 0) + 1;
  const sentIds: number[] = [];
  let learningDocument: TelegramMarkdownFile | undefined;
  const quizMessage = formatTelegramQuizLink(assignment);

  try {
    // Generate/save the lesson learning document inside try so any failure cleanly unlocks `sending` -> `failed`.
    learningDocument = await createAssignmentLearningDocument(book, assignment, pages, previousAssignment);

    if (existingRecord && !existingRecord.hasContent) {
      await updateBookAssignment({ ...existingRecord, hasContent: true, updatedAt: Date.now() }).catch(() => undefined);
    }

    const verification = await checkTelegramChannel();
    if (!verification.canPost || !verification.channel) {
      throw new TelegramClientError(verification.diagnostic || verification.message, {
        category: 'permanent',
        description: verification.errorCode || 'CANNOT_POST',
      });
    }

    const { token, chatId } = envConfig();
    const telegramFilename = formatTelegramBookDocumentFilename(book.title, assignment.dayNumber);
    const docRes = await sendDocument({
      chatId,
      botToken: token,
      filename: telegramFilename,
      content: learningDocument.content,
      contentType: 'text/markdown; charset=utf-8',
    });
    sentIds.push(docRes.messageId);

    const formattedQuizText = formatTelegramMessage(quizMessage);
    const msgRes = await sendMessage({
      chatId,
      botToken: token,
      text: formattedQuizText,
      parseMode: 'HTML',
      disableWebPagePreview: true,
      maxChunkLength: TELEGRAM_MAX_MESSAGE_LENGTH,
    });
    sentIds.push(...msgRes.messageIds);

    const now = Date.now();
    if (existingRecord) {
      await markLessonDelivered(existingRecord.id, sentIds, now);
    } else {
      saveFallbackAssignmentRecord({
        ...assignment,
        status: 'completed',
        deliveryState: 'delivered',
        deliveryStatus: 'sent',
        hasContent: true,
        deliveredAt: now,
        nextRetryAt: null,
        lastDeliveryError: undefined,
        deliveryUncertain: false,
        telegramMessageIds: sentIds,
        updatedAt: now,
      });
    }

    await recordDeliveryLog({
      userId,
      courseId: book.id,
      lessonId: assignment.id,
      triggerType: params.triggerType,
      attemptNumber,
      deliveryResult: 'delivered',
      telegramMessageIds: sentIds,
      errorCode: null,
      errorDetails: null,
      isPermanentError: false,
      retryAfterSeconds: null,
      durationMs: now - startedAt,
    });

    const botLabel = verification.bot?.username
      ? `@${verification.bot.username}`
      : verification.bot?.name || 'Telegram Bot';
    const deliveryRecord: TelegramDeliveryRecord = {
      id: existingRecord?.id || assignment.id,
      userId,
      bookId: book.id,
      assignmentId: assignment.id,
      status: 'completed',
      messageParts: [quizMessage],
      nextPart: 1,
      markdownFiles: [learningDocument],
      nextMarkdownFile: 1,
      telegramMessageIds: sentIds,
      channel: verification.channel.title,
      bot: botLabel,
      lastError: '',
      safeToRetry: false,
      retryAfterAt: null,
      createdAt: now,
      updatedAt: now,
    };

    return {
      delivery: deliveryRecord,
      channel: verification.channel.title,
      bot: botLabel,
      messageCount: sentIds.length,
      telegramMessageIds: sentIds,
    };
  } catch (error) {
    const now = Date.now();
    const { botToken } = getEffectiveChannelCredentials();
    const clientErr =
      error instanceof TelegramClientError
        ? error
        : new TelegramClientError(
            redactBotToken(error instanceof Error ? error.message : 'Telegram delivery failed.', botToken),
            {
              category: 'temporary',
              isUncertain: sentIds.length > 0,
              cause: error,
            },
          );

    const allSentIds = Array.from(new Set([...sentIds, ...clientErr.partialMessageIds]));
    // If document was already sent OR transport failed mid-send, mark uncertain so duplicates never auto-send
    const uncertain = Boolean(clientErr.isUncertain || allSentIds.length > 0);
    const safeToRetry = !uncertain && !clientErr.isPermanent;

    let scheduledRetryAt: number | null = null;
    if (existingRecord) {
      const failRes = await markLessonFailed(
        existingRecord.id,
        {
          errorMessage: clientErr.message,
          isPermanent: clientErr.isPermanent,
          isUncertain: uncertain,
          retryAfterSeconds: clientErr.retryAfterSeconds,
          partialMessageIds: allSentIds,
        },
        now,
      );
      scheduledRetryAt = failRes.scheduledRetryAt;
    }

    await recordDeliveryLog({
      userId,
      courseId: book.id,
      lessonId: assignment.id,
      triggerType: params.triggerType,
      attemptNumber,
      deliveryResult: uncertain ? 'uncertain' : scheduledRetryAt ? 'retry_scheduled' : 'failed',
      telegramMessageIds: allSentIds,
      errorCode: clientErr.telegramErrorCode ? String(clientErr.telegramErrorCode) : clientErr.category.toUpperCase(),
      errorDetails: clientErr.message,
      isPermanentError: clientErr.isPermanent,
      retryAfterSeconds: clientErr.retryAfterSeconds,
      durationMs: now - startedAt,
    });

    const deliveryMeta: TelegramDeliveryRecord = {
      id: existingRecord?.id || assignment.id,
      userId,
      bookId: book.id,
      assignmentId: assignment.id,
      status: uncertain ? 'uncertain' : 'failed',
      messageParts: [quizMessage],
      nextPart: allSentIds.length > 1 ? 1 : 0,
      markdownFiles: learningDocument ? [learningDocument] : [],
      nextMarkdownFile: allSentIds.length > 0 ? 1 : 0,
      telegramMessageIds: allSentIds,
      lastError: clientErr.message,
      safeToRetry,
      retryAfterAt: scheduledRetryAt,
      createdAt: now,
      updatedAt: now,
    };

    throw Object.assign(
      new TelegramClientError(clientErr.message, {
        statusCode: clientErr.statusCode,
        telegramErrorCode: clientErr.telegramErrorCode,
        description: clientErr.description,
        retryAfterSeconds: clientErr.retryAfterSeconds,
        category: clientErr.category,
        isUncertain: uncertain,
        partialMessageIds: allSentIds,
        cause: clientErr,
      }),
      { delivery: deliveryMeta },
    );
  }
}

export async function publishApprovedAssignment(
  userId: string,
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
  _enrichment?: EnrichedReadingContent,
  options: { triggerType?: DeliveryTriggerType; alreadyClaimed?: boolean; forceRetryBlockedDelivery?: boolean } = {},
) {
  void _enrichment;
  const res = await deliverLessonToChannel({
    userId,
    book,
    assignment,
    pages,
    previousAssignment,
    triggerType: options.triggerType || 'scheduler',
    requireApproved: true,
    alreadyClaimed: options.alreadyClaimed,
    forceRetryBlockedDelivery: options.forceRetryBlockedDelivery,
  });
  return res.delivery;
}

export async function publishLoadPlanPagesToTelegram(
  userId: string,
  book: BookRecord,
  assignment: BookAssignmentRecord,
  pages: BookPageRecord[],
  previousAssignment?: BookAssignmentRecord,
  _enrichment?: EnrichedReadingContent,
  options: {
    forceRetryBlockedDelivery?: boolean;
    forceResendCompleted?: boolean;
    triggerType?: DeliveryTriggerType;
    alreadyClaimed?: boolean;
  } = {},
) {
  void _enrichment;
  return deliverLessonToChannel({
    userId,
    book,
    assignment,
    pages,
    previousAssignment,
    triggerType: options.triggerType || 'manual_send',
    requireApproved: false,
    alreadyClaimed: options.alreadyClaimed,
    forceRetryBlockedDelivery: options.forceRetryBlockedDelivery,
    forceResendCompleted: options.forceResendCompleted,
  });
}

export async function deleteBookDeliveries(userId: string, bookId: string) {
  // Logs are preserved as audit history or scoped via assignment deletion; cleanup fallback records only.
  void userId;
  void bookId;
}
