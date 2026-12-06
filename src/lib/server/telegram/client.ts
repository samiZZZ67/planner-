import { sanitizeJsonPayloadString, sanitizePayload, sanitizeUtf8, splitTelegramHtml, stripHtml } from '../telegramFormatter';

export const TELEGRAM_API_BASE = 'https://api.telegram.org';
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_DEFAULT_CHUNK_LENGTH = 3900;
export const TELEGRAM_MAX_DOCUMENT_BYTES = 45 * 1024 * 1024;
export const TELEGRAM_JSON_TIMEOUT_MS = 15_000;
export const TELEGRAM_UPLOAD_TIMEOUT_MS = 60_000;

export type TelegramErrorCategory =
  | 'rate_limit'
  | 'temporary'
  | 'network'
  | 'timeout'
  | 'permanent';

export interface TelegramClientErrorOptions {
  statusCode?: number | null;
  telegramErrorCode?: number | null;
  description?: string;
  retryAfterSeconds?: number | null;
  category: TelegramErrorCategory;
  isUncertain?: boolean;
  partialMessageIds?: number[];
  cause?: unknown;
}

export class TelegramClientError extends Error {
  readonly statusCode: number | null;
  readonly telegramErrorCode: number | null;
  readonly description: string;
  readonly retryAfterSeconds: number | null;
  readonly category: TelegramErrorCategory;
  readonly isPermanent: boolean;
  readonly isRetryable: boolean;
  readonly isRateLimited: boolean;
  readonly isUncertain: boolean;
  readonly partialMessageIds: number[];
  // Backwards-compatible properties expected by legacy callers
  readonly retryAfter?: number;
  readonly transient?: boolean;
  readonly uncertain?: boolean;
  readonly messageIds?: number[];

  constructor(message: string, options: TelegramClientErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'TelegramClientError';
    this.statusCode = options.statusCode ?? null;
    this.telegramErrorCode = options.telegramErrorCode ?? null;
    this.description = options.description || message;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.category = options.category;
    this.isPermanent = options.category === 'permanent';
    this.isRetryable = !this.isPermanent;
    this.isRateLimited = options.category === 'rate_limit';
    this.isUncertain = Boolean(options.isUncertain);
    this.partialMessageIds = options.partialMessageIds ? [...options.partialMessageIds] : [];

    if (this.retryAfterSeconds !== null) {
      this.retryAfter = this.retryAfterSeconds;
    }
    this.transient = options.category === 'temporary' || options.category === 'network' || options.category === 'timeout';
    this.uncertain = this.isUncertain;
    if (this.partialMessageIds.length > 0) {
      this.messageIds = this.partialMessageIds;
    }
  }
}

export interface TelegramBotIdentity {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
}

export interface TelegramChatInfo {
  id: number | string;
  title?: string;
  type?: string;
  username?: string;
}

export interface TelegramChatMemberInfo {
  status: string;
  can_post_messages?: boolean;
  can_edit_messages?: boolean;
  can_delete_messages?: boolean;
}

export interface TelegramChannelVerification {
  ok: boolean;
  configured: boolean;
  connected: boolean;
  isChannel: boolean;
  isAdmin: boolean;
  canPost: boolean;
  channelId: string | null;
  errorCode: string | null;
  errorCategory?: TelegramErrorCategory | null;
  retryAfterSeconds?: number | null;
  diagnostic: string;
  message: string;
  bot: { id?: number; username: string | null; name: string | null } | null;
  channel: { id?: string; title: string; type: string; username?: string | null } | null;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface TelegramChannelConfig {
  botToken: string;
  channelId: string;
}

/**
 * Redacts a bot token from arbitrary error strings/URLs so credentials never enter logs or DB.
 */
export function redactBotToken(value: string, token?: string): string {
  let clean = String(value || '');
  if (token) {
    clean = clean.split(token).join('[REDACTED_BOT_TOKEN]');
  }
  return clean.replace(/\/bot[0-9]{6,}:[A-Za-z0-9_-]{20,}\//g, '/bot[REDACTED_BOT_TOKEN]/');
}

export function isValidChannelIdentifier(channelId: string): boolean {
  const trimmed = channelId.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  // Standard Telegram Bot API channel IDs: -100XXXXXXXXXX (or numeric negative chat ID, or @channelusername)
  return /^-100\d{5,}$/.test(trimmed) || /^@[A-Za-z0-9_]{5,}$/.test(trimmed);
}

/**
 * Resolve configured bot token and destination Telegram channel ID.
 * Primary channel variable: TELEGRAM_CHANNEL_ID (falls back cleanly to TELEGRAM_CHAT_ID).
 */
export function getConfiguredChannelCredentials(): {
  botToken?: string;
  channelId?: string;
} {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || undefined;
  const channelId =
    process.env.TELEGRAM_CHANNEL_ID?.trim() ||
    process.env.TELEGRAM_CHAT_ID?.trim() ||
    undefined;
  return { botToken, channelId };
}

export function requireChannelConfig(overrides?: { botToken?: string; channelId?: string }): TelegramChannelConfig {
  const envCreds = getConfiguredChannelCredentials();
  const botToken = overrides?.botToken?.trim() || envCreds.botToken;
  const channelId = overrides?.channelId?.trim() || envCreds.channelId;
  if (!botToken || !channelId) {
    throw new TelegramClientError(
      'Telegram is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID (format: -100XXXXXXXXXX) on the backend service.',
      { category: 'permanent', description: 'TELEGRAM_NOT_CONFIGURED' },
    );
  }
  if (!isValidChannelIdentifier(channelId)) {
    throw new TelegramClientError(
      'Invalid TELEGRAM_CHANNEL_ID format. Use the Telegram channel ID (for example -100XXXXXXXXXX) or public @channelusername.',
      { category: 'permanent', description: 'INVALID_CHANNEL_ID_FORMAT' },
    );
  }
  return { botToken, channelId };
}

function classifyTelegramFailure(
  statusCode: number,
  telegramCode: number | null,
  description: string,
  retryAfterSeconds: number | null,
): TelegramErrorCategory {
  if (telegramCode === 429 || statusCode === 429 || retryAfterSeconds !== null) {
    return 'rate_limit';
  }
  if (statusCode >= 500 || (telegramCode !== null && telegramCode >= 500)) {
    return 'temporary';
  }

  const normalized = description.toLowerCase();
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 404 ||
    telegramCode === 401 ||
    telegramCode === 403 ||
    telegramCode === 404 ||
    /unauthorized|chat not found|chat_id is empty|channel_private|not enough rights|have no rights|chat_write_forbidden|need administrator rights|bot was kicked|bot was blocked|bot is not a member|user is deactivated|wrong file identifier|document is empty|message text is empty|message must be non-empty|invalid file|failed to get http url content/.test(
      normalized,
    )
  ) {
    return 'permanent';
  }

  if (statusCode === 400 || telegramCode === 400) {
    return 'permanent';
  }

  return 'temporary';
}

function isEntityParseError(message: string): boolean {
  return /can't parse entities|parse_mode|entity|tag|html|markdown|utf-8|encoded/i.test(message);
}

function isDefinitelyBeforeSendFailure(error: unknown): boolean {
  const safeCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL']);
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && safeCodes.has(record.code)) return true;
    current = record.cause;
  }
  return false;
}

/**
 * Splits plain text or HTML safely respecting Telegram's 4,096-character limit,
 * Unicode surrogate pairs, and paragraph boundaries wherever possible.
 */
export function splitTelegramMessageText(text: string, maxLength = TELEGRAM_DEFAULT_CHUNK_LENGTH): string[] {
  const safeMax = Math.max(1, Math.min(TELEGRAM_MAX_MESSAGE_LENGTH, Math.floor(maxLength)));
  const cleaned = sanitizeUtf8(text);
  if (!cleaned.trim()) return [];

  if (/<[a-z/][\s\S]*>/i.test(cleaned) && safeMax >= 100) {
    return splitTelegramHtml(cleaned, safeMax)
      .map(chunk => sanitizeUtf8(chunk))
      .filter(chunk => chunk.trim().length > 0);
  }

  const parts: string[] = [];
  let remaining = cleaned;

  while (remaining.length > 0) {
    if (remaining.length <= safeMax) {
      if (remaining.trim()) parts.push(remaining);
      break;
    }

    const windowStart = Math.floor(safeMax * 0.55);
    const sliceWindow = remaining.slice(windowStart, safeMax);

    let splitIdx = safeMax;
    const paraBreak = sliceWindow.lastIndexOf('\n\n');
    const lineBreak = sliceWindow.lastIndexOf('\n');
    const sentenceBreak = sliceWindow.lastIndexOf('. ');
    const wordBreak = sliceWindow.lastIndexOf(' ');

    if (paraBreak !== -1) splitIdx = windowStart + paraBreak + 2;
    else if (lineBreak !== -1) splitIdx = windowStart + lineBreak + 1;
    else if (sentenceBreak !== -1) splitIdx = windowStart + sentenceBreak + 2;
    else if (wordBreak !== -1) splitIdx = windowStart + wordBreak + 1;

    // Never bisect a UTF-16 surrogate pair (high surrogate at splitIdx - 1)
    if (splitIdx > 0 && splitIdx < remaining.length) {
      const prevCode = remaining.charCodeAt(splitIdx - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
        splitIdx -= 1;
      }
    }

    if (splitIdx <= 0) {
      splitIdx = safeMax;
      if (splitIdx < remaining.length) {
        const prevCode = remaining.charCodeAt(splitIdx - 1);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
          splitIdx = Math.max(1, splitIdx - 1);
        }
      }
    }

    const part = sanitizeUtf8(remaining.slice(0, splitIdx));
    if (part.trim()) {
      parts.push(part);
    }
    remaining = sanitizeUtf8(remaining.slice(splitIdx));
  }

  return parts;
}

/**
 * Strip basic Markdown syntax into safe readable plain text when a Markdown parse error occurs.
 */
function stripMarkdownSyntax(text: string): string {
  return sanitizeUtf8(stripHtml(text))
    .replace(/\\([_*[\]()~`>#+\-=|{}.!])/g, '$1');
}

interface TelegramApiEnvelope<T> {
  ok?: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: {
    retry_after?: number;
  };
}

/**
 * Direct, centralized Telegram Bot API HTTPS transport.
 * All Telegram HTTP calls in the application must pass through this function.
 */
export async function callTelegramBotApi<T>(
  method: string,
  options: {
    botToken?: string;
    jsonBody?: unknown;
    formData?: FormData;
    timeoutMs?: number;
    mutatingSend?: boolean;
  } = {},
): Promise<T> {
  const token = options.botToken?.trim() || getConfiguredChannelCredentials().botToken;
  if (!token) {
    throw new TelegramClientError(
      'Telegram bot token is missing. Set TELEGRAM_BOT_TOKEN on the backend service.',
      { category: 'permanent', description: 'MISSING_BOT_TOKEN' },
    );
  }

  const timeoutMs =
    options.timeoutMs ?? (options.formData ? TELEGRAM_UPLOAD_TIMEOUT_MS : TELEGRAM_JSON_TIMEOUT_MS);

  let body: BodyInit | undefined;
  let headers: Record<string, string> | undefined;

  if (options.formData) {
    body = options.formData;
  } else if (options.jsonBody !== undefined) {
    const cleanPayload = sanitizePayload(options.jsonBody);
    const serialized = sanitizeJsonPayloadString(JSON.stringify(cleanPayload));
    body = serialized;
    headers = { 'content-type': 'application/json; charset=utf-8' };
  }

  let response: Response;
  try {
    response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
  } catch (networkErr) {
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
    const isTimeout =
      networkErr instanceof Error &&
      (networkErr.name === 'TimeoutError' || networkErr.name === 'AbortError' || /timeout|aborted/i.test(rawMsg));
    const safeMsg = redactBotToken(rawMsg, token);
    throw new TelegramClientError(
      isTimeout
        ? `Telegram request timed out after ${timeoutMs}ms (${method}).`
        : `Telegram network failure (${method}): ${safeMsg}`,
      {
        category: isTimeout ? 'timeout' : 'network',
        // The Bot API may have accepted a mutating request before the
        // connection failed. Do not automatically resend that ambiguous send.
        isUncertain: Boolean(options.mutatingSend) && !isDefinitelyBeforeSendFailure(networkErr),
        cause: networkErr,
      },
    );
  }

  let data: TelegramApiEnvelope<T> | null = null;
  let rawText = '';
  try {
    rawText = await response.text();
    data = rawText ? (JSON.parse(rawText) as TelegramApiEnvelope<T>) : null;
  } catch (parseErr) {
    throw new TelegramClientError(
      `Malformed response from Telegram Bot API (${method}, HTTP ${response.status}).`,
      {
        statusCode: response.status,
        category: 'temporary',
        isUncertain: Boolean(options.mutatingSend),
        description: redactBotToken(rawText.slice(0, 300), token),
        cause: parseErr,
      },
    );
  }

  if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
    throw new TelegramClientError(
      `Unexpected Telegram Bot API envelope (${method}, HTTP ${response.status}).`,
      {
        statusCode: response.status,
        category: 'temporary',
        isUncertain: Boolean(options.mutatingSend),
      },
    );
  }

  if (!response.ok || !data.ok || data.result === undefined) {
    const telegramCode = typeof data.error_code === 'number' ? data.error_code : null;
    const retryAfterSeconds =
      typeof data.parameters?.retry_after === 'number' && Number.isFinite(data.parameters.retry_after)
        ? Math.max(1, Math.ceil(data.parameters.retry_after))
        : null;
    const description = redactBotToken(data.description || `HTTP ${response.status}`, token);
    const category = classifyTelegramFailure(response.status, telegramCode, description, retryAfterSeconds);
    const msg =
      category === 'rate_limit' && retryAfterSeconds !== null
        ? `Telegram rate limit (HTTP 429): retry after ${retryAfterSeconds}s (${description}).`
        : category === 'temporary'
          ? `Telegram temporary server error (${telegramCode ?? response.status}): ${description}`
          : `Telegram API error (${telegramCode ?? response.status}): ${description}`;

    throw new TelegramClientError(msg, {
      statusCode: response.status,
      telegramErrorCode: telegramCode,
      description,
      retryAfterSeconds,
      category,
      // Explicit Telegram API error responses (`ok: false`) were not accepted; allow retry if retryable.
      isUncertain: data.ok === true && data.result === undefined && Boolean(options.mutatingSend),
    });
  }

  return data.result;
}

export async function getMe(botToken?: string): Promise<TelegramBotIdentity> {
  return callTelegramBotApi<TelegramBotIdentity>('getMe', { botToken, mutatingSend: false });
}

export async function getChat(channelId?: string, botToken?: string): Promise<TelegramChatInfo> {
  const cfg = requireChannelConfig({ botToken, channelId });
  return callTelegramBotApi<TelegramChatInfo>('getChat', {
    botToken: cfg.botToken,
    jsonBody: { chat_id: cfg.channelId },
    mutatingSend: false,
  });
}

export async function getChatMember(
  userId: number,
  channelId?: string,
  botToken?: string,
): Promise<TelegramChatMemberInfo> {
  const cfg = requireChannelConfig({ botToken, channelId });
  return callTelegramBotApi<TelegramChatMemberInfo>('getChatMember', {
    botToken: cfg.botToken,
    jsonBody: { chat_id: cfg.channelId, user_id: userId },
    mutatingSend: false,
  });
}

/**
 * Verifies the configured single Telegram channel:
 * 1. Calls getMe to validate bot token.
 * 2. Calls getChat using the single configured Telegram channel.
 * 3. Confirms destination type is strictly "channel".
 * 4. Calls getChatMember to verify administrator/creator status AND can_post_messages === true.
 */
export async function verifyTelegramChannel(overrides?: {
  botToken?: string;
  channelId?: string;
}): Promise<TelegramChannelVerification> {
  const creds = {
    botToken: overrides?.botToken?.trim() || getConfiguredChannelCredentials().botToken,
    channelId: overrides?.channelId?.trim() || getConfiguredChannelCredentials().channelId,
  };

  if (!creds.botToken || !creds.channelId) {
    return {
      ok: false,
      configured: false,
      connected: false,
      isChannel: false,
      isAdmin: false,
      canPost: false,
      channelId: creds.channelId || null,
      errorCode: 'MISSING_CONFIG',
      errorCategory: 'permanent',
      retryAfterSeconds: null,
      diagnostic: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID (format: -100XXXXXXXXXX) on the backend service.',
      message: 'Telegram is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID.',
      bot: null,
      channel: null,
    };
  }

  if (!isValidChannelIdentifier(creds.channelId)) {
    return {
      ok: false,
      configured: true,
      connected: false,
      isChannel: false,
      isAdmin: false,
      canPost: false,
      channelId: creds.channelId,
      errorCode: 'INVALID_CHANNEL_ID',
      errorCategory: 'permanent',
      retryAfterSeconds: null,
      diagnostic: 'TELEGRAM_CHANNEL_ID must be a valid Telegram channel ID (-100XXXXXXXXXX) or public @username.',
      message: 'Invalid TELEGRAM_CHANNEL_ID format.',
      bot: null,
      channel: null,
    };
  }

  let bot: TelegramBotIdentity;
  try {
    bot = await getMe(creds.botToken);
  } catch (err) {
    const clientErr = err instanceof TelegramClientError ? err : null;
    const detail = err instanceof Error ? redactBotToken(err.message, creds.botToken) : 'getMe failed';
    return {
      ok: false,
      configured: true,
      connected: false,
      isChannel: false,
      isAdmin: false,
      canPost: false,
      channelId: creds.channelId,
      errorCode: clientErr?.isPermanent === false ? 'TELEGRAM_UNREACHABLE' : 'INVALID_BOT_TOKEN',
      errorCategory: clientErr?.category || 'permanent',
      retryAfterSeconds: clientErr?.retryAfterSeconds ?? null,
      diagnostic: `Bot token verification (getMe) failed: ${detail}`,
      message: `Bot token verification failed: ${detail}`,
      bot: null,
      channel: null,
    };
  }

  const botSummary = { id: bot.id, username: bot.username || null, name: bot.first_name || null };

  let chat: TelegramChatInfo;
  try {
    chat = await getChat(creds.channelId, creds.botToken);
  } catch (err) {
    const clientErr = err instanceof TelegramClientError ? err : null;
    const detail = err instanceof Error ? redactBotToken(err.message, creds.botToken) : 'getChat failed';
    return {
      ok: false,
      configured: true,
      connected: false,
      isChannel: false,
      isAdmin: false,
      canPost: false,
      channelId: creds.channelId,
      errorCode: clientErr?.isPermanent === false ? 'TELEGRAM_UNREACHABLE' : 'CHANNEL_NOT_FOUND',
      errorCategory: clientErr?.category || 'permanent',
      retryAfterSeconds: clientErr?.retryAfterSeconds ?? null,
      diagnostic: `Channel lookup (getChat) failed for ${creds.channelId}: ${detail}`,
      message: `Could not resolve Telegram channel ${creds.channelId}: ${detail}`,
      bot: botSummary,
      channel: null,
    };
  }

  const chatType = String(chat.type || 'unknown').toLowerCase();
  const channelSummary = {
    id: String(chat.id),
    title: chat.title || chat.username || String(chat.id),
    type: chatType,
    username: chat.username || null,
  };

  if (chatType !== 'channel') {
    const diagnostic = `Destination chat "${channelSummary.title}" has type "${chatType}", not a Telegram channel. Only channel destinations are supported.`;
    return {
      ok: false,
      configured: true,
      connected: true,
      isChannel: false,
      isAdmin: false,
      canPost: false,
      channelId: String(chat.id),
      errorCode: 'NOT_A_CHANNEL',
      errorCategory: 'permanent',
      retryAfterSeconds: null,
      diagnostic,
      message: diagnostic,
      bot: botSummary,
      channel: channelSummary,
    };
  }

  let member: TelegramChatMemberInfo;
  try {
    member = await getChatMember(bot.id, creds.channelId, creds.botToken);
  } catch (err) {
    const clientErr = err instanceof TelegramClientError ? err : null;
    const detail = err instanceof Error ? redactBotToken(err.message, creds.botToken) : 'getChatMember failed';
    return {
      ok: false,
      configured: true,
      connected: true,
      isChannel: true,
      isAdmin: false,
      canPost: false,
      channelId: String(chat.id),
      errorCode: clientErr?.isPermanent === false ? 'TELEGRAM_UNREACHABLE' : 'BOT_NOT_CHANNEL_MEMBER',
      errorCategory: clientErr?.category || 'permanent',
      retryAfterSeconds: clientErr?.retryAfterSeconds ?? null,
      diagnostic: `Bot membership check (getChatMember) failed for channel "${channelSummary.title}": ${detail}`,
      message: `Bot does not have verified administrator access in channel "${channelSummary.title}": ${detail}`,
      bot: botSummary,
      channel: channelSummary,
    };
  }

  const isCreator = member.status === 'creator';
  const isAdmin = isCreator || member.status === 'administrator';
  const canPost = isCreator
    ? member.can_post_messages !== false
    : member.status === 'administrator' && member.can_post_messages === true;

  if (!isAdmin) {
    const diagnostic = `Bot status in channel "${channelSummary.title}" is "${member.status}", not administrator.`;
    return {
      ok: false,
      configured: true,
      connected: true,
      isChannel: true,
      isAdmin: false,
      canPost: false,
      channelId: String(chat.id),
      errorCode: 'BOT_NOT_ADMIN',
      errorCategory: 'permanent',
      retryAfterSeconds: null,
      diagnostic,
      message: diagnostic,
      bot: botSummary,
      channel: channelSummary,
    };
  }

  if (!canPost) {
    const diagnostic = `Bot is an administrator in channel "${channelSummary.title}" but lacks "can_post_messages" permission.`;
    return {
      ok: false,
      configured: true,
      connected: true,
      isChannel: true,
      isAdmin: true,
      canPost: false,
      channelId: String(chat.id),
      errorCode: 'MISSING_POST_PERMISSION',
      errorCategory: 'permanent',
      retryAfterSeconds: null,
      diagnostic,
      message: diagnostic,
      bot: botSummary,
      channel: channelSummary,
    };
  }

  return {
    ok: true,
    configured: true,
    connected: true,
    isChannel: true,
    isAdmin: true,
    canPost: true,
    channelId: String(chat.id),
    errorCode: null,
    errorCategory: null,
    retryAfterSeconds: null,
    diagnostic: `Verified channel "${channelSummary.title}" (${channelSummary.id}): bot @${bot.username || bot.id} is administrator with can_post_messages=true.`,
    message: 'Bot can publish to the configured channel.',
    bot: botSummary,
    channel: channelSummary,
  };
}

export interface SendMessageOptions {
  chatId?: string | number;
  botToken?: string;
  text: string;
  parseMode?: 'HTML' | 'Markdown' | 'MarkdownV2';
  disableWebPagePreview?: boolean;
  replyMarkup?: { inline_keyboard: InlineKeyboardButton[][] };
  maxChunkLength?: number;
}

/**
 * Sends a text message (automatically split under Telegram's 4096-character limit with safe
 * Unicode/paragraph splitting and Markdown/HTML entity parse fallback).
 */
export async function sendMessage(options: SendMessageOptions): Promise<{
  messageIds: number[];
  primaryMessageId: number;
}> {
  const token = options.botToken?.trim() || getConfiguredChannelCredentials().botToken;
  const chatId =
    options.chatId !== undefined
      ? String(options.chatId).trim()
      : requireChannelConfig({ botToken: token }).channelId;

  if (!chatId) {
    throw new TelegramClientError('Destination Telegram chat/channel ID is missing.', {
      category: 'permanent',
      description: 'MISSING_CHANNEL_ID',
    });
  }

  const sanitizedInput = sanitizeUtf8(options.text || '');
  if (!sanitizedInput.trim()) {
    throw new TelegramClientError('Refusing to send an empty Telegram message.', {
      category: 'permanent',
      description: 'EMPTY_MESSAGE',
    });
  }

  const maxChunk = Math.max(1, Math.min(TELEGRAM_MAX_MESSAGE_LENGTH, options.maxChunkLength ?? TELEGRAM_DEFAULT_CHUNK_LENGTH));
  const chunks = splitTelegramMessageText(sanitizedInput, maxChunk);
  if (chunks.length === 0) {
    throw new TelegramClientError('Refusing to send an empty Telegram message.', {
      category: 'permanent',
      description: 'EMPTY_MESSAGE',
    });
  }

  const messageIds: number[] = [];
  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    if (!chunk.trim()) continue;
    const isLast = idx === chunks.length - 1;
    const replyMarkup = isLast ? options.replyMarkup : undefined;

    try {
      const sent = await callTelegramBotApi<{ message_id: number }>('sendMessage', {
        botToken: token,
        jsonBody: {
          chat_id: chatId,
          text: chunk,
          ...(options.parseMode ? { parse_mode: options.parseMode } : {}),
          disable_web_page_preview: options.disableWebPagePreview ?? true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
        mutatingSend: true,
      });
      messageIds.push(sent.message_id);
    } catch (err) {
      if (err instanceof TelegramClientError && options.parseMode && isEntityParseError(err.message)) {
        const plainChunks = splitTelegramMessageText(
          options.parseMode === 'HTML' ? stripHtml(chunk) : stripMarkdownSyntax(chunk),
          TELEGRAM_MAX_MESSAGE_LENGTH,
        );
        if (plainChunks.length === 0) {
          throw err;
        }
        try {
          for (let pIdx = 0; pIdx < plainChunks.length; pIdx += 1) {
            const fallbackRes = await callTelegramBotApi<{ message_id: number }>('sendMessage', {
              botToken: token,
              jsonBody: {
                chat_id: chatId,
                text: plainChunks[pIdx],
                disable_web_page_preview: options.disableWebPagePreview ?? true,
                ...(isLast && pIdx === plainChunks.length - 1 && replyMarkup ? { reply_markup: replyMarkup } : {}),
              },
              mutatingSend: true,
            });
            messageIds.push(fallbackRes.message_id);
          }
          continue;
        } catch (fallbackErr) {
          if (fallbackErr instanceof TelegramClientError && messageIds.length > 0) {
            throw new TelegramClientError(fallbackErr.message, {
              statusCode: fallbackErr.statusCode,
              telegramErrorCode: fallbackErr.telegramErrorCode,
              description: fallbackErr.description,
              retryAfterSeconds: fallbackErr.retryAfterSeconds,
              category: fallbackErr.category,
              isUncertain: true,
              partialMessageIds: messageIds,
              cause: fallbackErr,
            });
          }
          throw fallbackErr;
        }
      }

      if (err instanceof TelegramClientError && messageIds.length > 0) {
        throw new TelegramClientError(err.message, {
          statusCode: err.statusCode,
          telegramErrorCode: err.telegramErrorCode,
          description: err.description,
          retryAfterSeconds: err.retryAfterSeconds,
          category: err.category,
          isUncertain: true,
          partialMessageIds: messageIds,
          cause: err,
        });
      }
      throw err;
    }
  }

  return {
    messageIds,
    primaryMessageId: messageIds[0],
  };
}

export interface SendDocumentOptions {
  chatId?: string | number;
  botToken?: string;
  filename: string;
  content: string | Uint8Array | Buffer;
  contentType?: string;
  caption?: string;
}

/**
 * Sends a document to Telegram using multipart FormData and direct Bot API HTTPS upload.
 * Preserves exact filename and avoids attaching unnecessary captions.
 */
export async function sendDocument(options: SendDocumentOptions): Promise<{ messageId: number }> {
  const token = options.botToken?.trim() || getConfiguredChannelCredentials().botToken;
  const chatId =
    options.chatId !== undefined
      ? String(options.chatId).trim()
      : requireChannelConfig({ botToken: token }).channelId;

  const filename = sanitizeUtf8(options.filename || '').trim();
  if (!filename) {
    throw new TelegramClientError('Document filename is required.', {
      category: 'permanent',
      description: 'INVALID_FILENAME',
    });
  }

  const rawBytes =
    typeof options.content === 'string'
      ? new TextEncoder().encode(sanitizeUtf8(options.content))
      : new Uint8Array(options.content);

  if (rawBytes.byteLength <= 0) {
    throw new TelegramClientError('Refusing to send an empty document.', {
      category: 'permanent',
      description: 'EMPTY_DOCUMENT',
    });
  }
  if (rawBytes.byteLength > TELEGRAM_MAX_DOCUMENT_BYTES) {
    throw new TelegramClientError('Document exceeds Telegram Bot API size limit (45 MB).', {
      category: 'permanent',
      description: 'DOCUMENT_TOO_LARGE',
    });
  }

  const form = new FormData();
  form.set('chat_id', chatId);
  form.set(
    'document',
    new Blob([rawBytes], { type: options.contentType || 'text/markdown; charset=utf-8' }),
    filename,
  );
  if (options.caption?.trim()) {
    form.set('caption', sanitizeUtf8(options.caption).slice(0, 1024));
  }

  const result = await callTelegramBotApi<{ message_id?: number }>('sendDocument', {
    botToken: token,
    formData: form,
    timeoutMs: TELEGRAM_UPLOAD_TIMEOUT_MS,
    mutatingSend: true,
  });

  if (!result?.message_id) {
    throw new TelegramClientError('Telegram sendDocument succeeded without a message_id.', {
      category: 'temporary',
      isUncertain: true,
    });
  }

  return { messageId: result.message_id };
}
