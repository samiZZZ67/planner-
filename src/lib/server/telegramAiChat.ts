import { randomUUID } from 'node:crypto';
import { getDb } from './neon';
import {
  getTelegramAiChatLocal,
  saveTelegramAiChatLocal,
} from './localDb';
import {
  answerTelegramCallback,
  sendTelegramPlainText,
  sendTelegramPlainTextWithKeyboard,
  sendTelegramMessageWithFallback,
  sendTelegramMessageWithKeyboard,
  splitTelegramText,
  type InlineKeyboardButton,
} from './telegram';
import { escapeTelegramHtml } from './telegramFormatter';
import { getAIProvidersStatus } from './ai/providers';
import { POST as handleSamAIChat } from '@/app/api/ai/chat/route';
import { createSessionToken } from './auth';
import { getSectionsFromDb, getTasksFromDb } from './tasks';
import { getTraditionalDayDate } from '../date/ethiopianTime';

type TelegramAiProviderSelection =
  | 'system'
  | 'auto'
  | 'groq-1'
  | 'groq-2'
  | 'groq-3'
  | 'gemini-1'
  | 'gemini-2'
  | 'gemini-3';

interface TelegramAiProviderChoice {
  id: TelegramAiProviderSelection;
  name: string;
}

export interface TelegramAiMessage {
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  timestamp: number;
}

export interface TelegramAiConversation {
  id: string;
  title: string;
  model: string;
  messages: TelegramAiMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface TelegramAiChatState {
  telegramUserId: string;
  selectedModel: TelegramAiProviderSelection;
  activeConversationId: string;
  conversations: TelegramAiConversation[];
  updatedAt: number;
}

const PROVIDER_PAGE_SIZE = 8;
const HISTORY_PAGE_SIZE = 8;
const MAX_TELEGRAM_TEXT = 3500;
let schemaPromise: Promise<void> | null = null;

const TELEGRAM_AI_PROVIDER_SELECTIONS: TelegramAiProviderSelection[] = [
  'system',
  'auto',
  'groq-1',
  'groq-2',
  'groq-3',
  'gemini-1',
  'gemini-2',
  'gemini-3',
];

function normalizeProviderSelection(value: unknown): TelegramAiProviderSelection {
  return typeof value === 'string' && TELEGRAM_AI_PROVIDER_SELECTIONS.includes(value as TelegramAiProviderSelection)
    ? value as TelegramAiProviderSelection
    : 'system';
}

function getTelegramAiProviderChoices(): TelegramAiProviderChoice[] {
  const status = getAIProvidersStatus();
  const activeProvider = status.activeProviderId === 'auto'
    ? 'Auto provider chain'
    : status.providers.find(provider => provider.id === status.activeProviderId)?.name || status.activeProviderId;
  const choices: TelegramAiProviderChoice[] = [
    { id: 'system', name: `Website setting · ${activeProvider}` },
    { id: 'auto', name: 'Auto · Groq then Gemini' },
  ];

  for (const provider of status.providers) {
    if (!provider.configured || !TELEGRAM_AI_PROVIDER_SELECTIONS.includes(provider.id as TelegramAiProviderSelection)) continue;
    choices.push({
      id: provider.id as TelegramAiProviderSelection,
      name: `${provider.name} · ${provider.model}`,
    });
  }

  return choices;
}

function getTelegramAiProviderChoiceName(selection: TelegramAiProviderSelection): string {
  return getTelegramAiProviderChoices().find(choice => choice.id === selection)?.name || selection;
}

function ensureChatSchema(sql: NonNullable<ReturnType<typeof getDb>>): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = sql`CREATE TABLE IF NOT EXISTS telegram_ai_chat_state (
      telegram_user_id VARCHAR(32) PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    )`.then(() => undefined).catch(error => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

function makeConversation(model: string, now = Date.now()): TelegramAiConversation {
  return {
    id: randomUUID(),
    title: 'New chat',
    model,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeState(value: unknown, telegramUserId: string): TelegramAiChatState | null {
  if (!isRecord(value) || !Array.isArray(value.conversations)) return null;
  const conversations = value.conversations.flatMap(item => {
    if (!isRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.messages)) return [];
    const messages: TelegramAiMessage[] = item.messages.flatMap(message => {
      if (!isRecord(message) || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') return [];
      return [{
        role: message.role,
        content: message.content,
        ...(typeof message.model === 'string' ? { model: message.model } : {}),
        timestamp: Number(message.timestamp) || 0,
      }];
    });
    return [{
      id: item.id,
      title: typeof item.title === 'string' ? item.title : 'Saved chat',
      model: typeof item.model === 'string' ? item.model : 'auto',
      messages,
      createdAt: Number(item.createdAt) || Date.now(),
      updatedAt: Number(item.updatedAt) || Date.now(),
    } satisfies TelegramAiConversation];
  });
  const activeConversationId = typeof value.activeConversationId === 'string'
    ? value.activeConversationId
    : '';
  const activeExists = conversations.some(item => item.id === activeConversationId);
  // Migrate previous Telegram catalog model IDs to the website's configured provider chain.
  const selectedModel = normalizeProviderSelection(value.selectedModel);
  const state: TelegramAiChatState = {
    telegramUserId,
    selectedModel,
    activeConversationId: activeExists ? activeConversationId : '',
    conversations,
    updatedAt: Number(value.updatedAt) || Date.now(),
  };
  if (!state.activeConversationId) {
    const conversation = makeConversation(selectedModel, state.updatedAt);
    state.conversations.push(conversation);
    state.activeConversationId = conversation.id;
  }
  return state;
}

export async function getTelegramAiChatState(telegramUserId: string): Promise<TelegramAiChatState> {
  const localState = normalizeState(getTelegramAiChatLocal(telegramUserId), telegramUserId);
  const sql = getDb();
  if (sql) {
    try {
      await ensureChatSchema(sql);
      const rows = await sql`SELECT data FROM telegram_ai_chat_state WHERE telegram_user_id = ${telegramUserId} LIMIT 1`;
      const databaseState = normalizeState(rows[0]?.data, telegramUserId);
      if (localState && databaseState && localState.updatedAt > databaseState.updatedAt) {
        await saveTelegramAiChatState(localState);
        return localState;
      }
      if (databaseState) {
        saveTelegramAiChatLocal(databaseState);
        return databaseState;
      }
      if (localState) {
        await saveTelegramAiChatState(localState);
        return localState;
      }
    } catch (error) {
      console.warn('[Telegram AI] Database read failed; using local chat persistence:', error instanceof Error ? error.message : 'Unknown error');
      if (localState) return localState;
    }
  } else if (localState) {
    return localState;
  }

  const now = Date.now();
  const conversation = makeConversation('system', now);
  const state: TelegramAiChatState = {
    telegramUserId,
    selectedModel: 'system',
    activeConversationId: conversation.id,
    conversations: [conversation],
    updatedAt: now,
  };
  await saveTelegramAiChatState(state);
  return state;
}

export async function saveTelegramAiChatState(state: TelegramAiChatState): Promise<void> {
  state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
  saveTelegramAiChatLocal(state);
  const sql = getDb();
  if (!sql) return;
  try {
    await ensureChatSchema(sql);
    await sql`
      INSERT INTO telegram_ai_chat_state (telegram_user_id, data, updated_at)
      VALUES (${state.telegramUserId}, ${JSON.stringify(state)}::jsonb, ${state.updatedAt})
      ON CONFLICT (telegram_user_id) DO UPDATE
      SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at
    `;
  } catch (error) {
    console.warn('[Telegram AI] Database write failed; local chat persistence was updated:', error instanceof Error ? error.message : 'Unknown error');
  }
}

const userLocks = new Map<string, Promise<void>>();

/** Serialize webhook updates from the same Telegram user within this server process. */
export async function withTelegramAiUserLock<T>(telegramUserId: string, action: () => Promise<T>): Promise<T> {
  const previous = userLocks.get(telegramUserId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => current);
  userLocks.set(telegramUserId, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (userLocks.get(telegramUserId) === tail) userLocks.delete(telegramUserId);
  }
}

function activeConversation(state: TelegramAiChatState): TelegramAiConversation {
  let conversation = state.conversations.find(item => item.id === state.activeConversationId);
  if (!conversation) {
    conversation = makeConversation(state.selectedModel);
    state.conversations.push(conversation);
    state.activeConversationId = conversation.id;
  }
  return conversation;
}

function providerKeyboard(choices: TelegramAiProviderChoice[], page: number, selectedProvider: string): InlineKeyboardButton[][] {
  const maxPage = Math.max(0, Math.ceil(choices.length / PROVIDER_PAGE_SIZE) - 1);
  const safePage = Math.max(0, Math.min(page, maxPage));
  const items = choices.slice(safePage * PROVIDER_PAGE_SIZE, (safePage + 1) * PROVIDER_PAGE_SIZE);
  const keyboard: InlineKeyboardButton[][] = [];
  for (let index = 0; index < items.length; index += 2) {
    keyboard.push(items.slice(index, index + 2).map(choice => ({
      text: `${choice.id === selectedProvider ? '✓ ' : ''}${choice.name.slice(0, 35)}`,
      callback_data: `tgai:model:${choice.id}`,
    })));
  }
  const navigation: InlineKeyboardButton[] = [];
  if (safePage > 0) navigation.push({ text: '‹ Previous', callback_data: `tgai:models:${safePage - 1}` });
  if (safePage < maxPage) navigation.push({ text: 'More providers ›', callback_data: `tgai:models:${safePage + 1}` });
  if (navigation.length) keyboard.push(navigation);
  return keyboard;
}

export async function sendTelegramModelPicker(chatId: string | number, telegramUserId: string, page = 0): Promise<void> {
  const [state, choices] = await Promise.all([
    getTelegramAiChatState(telegramUserId),
    Promise.resolve(getTelegramAiProviderChoices()),
  ]);
  const pageCount = Math.max(1, Math.ceil(choices.length / PROVIDER_PAGE_SIZE));
  await sendTelegramMessageWithKeyboard(
    String(chatId),
    `<b>Choose an AI provider</b>\nCurrent: ${escapeTelegramHtml(getTelegramAiProviderChoiceName(state.selectedModel))}\nPage ${Math.min(page + 1, pageCount)} of ${pageCount}`,
    providerKeyboard(choices, page, state.selectedModel),
  );
}

function historyKeyboard(state: TelegramAiChatState, page: number): { text: string; reply_markup: { inline_keyboard: InlineKeyboardButton[][] } } | null {
  const conversations = state.conversations
    .filter(item => item.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  if (!conversations.length) return null;
  const maxPage = Math.max(0, Math.ceil(conversations.length / HISTORY_PAGE_SIZE) - 1);
  const safePage = Math.max(0, Math.min(page, maxPage));
  const items = conversations.slice(safePage * HISTORY_PAGE_SIZE, (safePage + 1) * HISTORY_PAGE_SIZE);
  const keyboard: InlineKeyboardButton[][] = items.map(conversation => [{
    text: `${conversation.id === state.activeConversationId ? '● ' : ''}${conversation.title.slice(0, 45)}`,
    callback_data: `tgai:history:${conversation.id}`,
  }]);
  const navigation: InlineKeyboardButton[] = [];
  if (safePage > 0) navigation.push({ text: '‹ Previous', callback_data: `tgai:historypage:${safePage - 1}` });
  if (safePage < maxPage) navigation.push({ text: 'Next ›', callback_data: `tgai:historypage:${safePage + 1}` });
  if (navigation.length) keyboard.push(navigation);
  return {
    text: `<b>Saved chats</b> · ${conversations.length} total\nSelect a conversation to review it.`,
    reply_markup: { inline_keyboard: keyboard },
  };
}

async function sendHistory(chatId: string | number, telegramUserId: string, page = 0): Promise<void> {
  const state = await getTelegramAiChatState(telegramUserId);
  const history = historyKeyboard(state, page);
  if (!history) {
    await sendTelegramMessageWithFallback(String(chatId), 'No saved chats yet. Send a message to start one.');
    return;
  }
  await sendTelegramMessageWithKeyboard(String(chatId), history.text, history.reply_markup.inline_keyboard);
}

async function sendConversationHistory(chatId: string | number, state: TelegramAiChatState, conversationId: string, page = 0): Promise<void> {
  const conversation = state.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    await sendTelegramMessageWithFallback(String(chatId), 'That saved chat is no longer available. Use /history to refresh the list.');
    return;
  }
  const pageCount = Math.max(1, Math.ceil(conversation.messages.length / 10));
  const safePage = Math.max(0, Math.min(page, pageCount - 1));
  const end = conversation.messages.length - safePage * 10;
  const start = Math.max(0, end - 10);
  const transcript = conversation.messages.slice(start, end).map(message => {
    const speaker = message.role === 'user' ? 'You' : "Sam's AI";
    return `${speaker}: ${message.content}`;
  }).join('\n\n');
  const keyboard: InlineKeyboardButton[] = [];
  if (start > 0) keyboard.push({ text: '‹ Older messages', callback_data: `tgai:historychat:${conversation.id}:${safePage + 1}` });
  if (safePage > 0) keyboard.push({ text: 'Newer messages ›', callback_data: `tgai:historychat:${conversation.id}:${safePage - 1}` });
  const pageStatus = conversation.messages.length > 10
    ? `Messages ${start + 1}–${end} of ${conversation.messages.length}`
    : `${conversation.messages.length} messages`;
  const header = `${conversation.title} · ${conversation.model}\n${pageStatus}\n\n`;
  const chunks = splitTelegramText(transcript || '(This conversation is empty.)', MAX_TELEGRAM_TEXT - 200);
  if (keyboard.length) {
    await sendTelegramPlainTextWithKeyboard(String(chatId), header + (chunks[0] || ''), [keyboard]);
  } else {
    await sendTelegramPlainText(String(chatId), header + (chunks[0] || ''));
  }
  for (const chunk of chunks.slice(1)) {
    await sendTelegramPlainText(String(chatId), chunk);
  }
}

async function startNewConversation(chatId: string | number, telegramUserId: string): Promise<void> {
  const state = await getTelegramAiChatState(telegramUserId);
  const conversation = makeConversation(state.selectedModel);
  state.conversations.push(conversation);
  state.activeConversationId = conversation.id;
  await saveTelegramAiChatState(state);
  await sendTelegramMessageWithKeyboard(
    String(chatId),
    `<b>New chat ready.</b>\nProvider: ${escapeTelegramHtml(getTelegramAiProviderChoiceName(state.selectedModel))}\nYour saved chats remain available with /history.`,
    [[{ text: 'Choose provider', callback_data: 'tgai:models:0' }, { text: 'Help', callback_data: 'tgai:help' }]],
  );
}

function extractTelegramCommand(text: string): { name: string; args: string } | null {
  const match = text.trim().match(/^\/([a-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
  return match ? { name: match[1].toLowerCase(), args: match[2]?.trim() || '' } : null;
}

async function sendHelp(chatId: string | number): Promise<void> {
  await sendTelegramMessageWithFallback(
    String(chatId),
    '<b>Sam’s AI chat</b>\nSend a message to chat with Sam’s AI.\n\n/start — start direct chat\n/model — choose website AI settings, Gemini, or Groq\n/new — start a fresh conversation\n/history — review saved chats\n/help — show these commands\n/app — open Sam’s AI in the Mini App',
  );
}

export async function handleTelegramAiCommand(chatId: string | number, telegramUserId: string, text: string): Promise<void> {
  const command = extractTelegramCommand(text);
  if (!command) return;
  switch (command.name) {
    case 'model':
      await sendTelegramModelPicker(chatId, telegramUserId);
      return;
    case 'new':
      await startNewConversation(chatId, telegramUserId);
      return;
    case 'history':
      await sendHistory(chatId, telegramUserId);
      return;
    case 'help':
      await sendHelp(chatId);
      return;
    default:
      await sendTelegramMessageWithFallback(String(chatId), 'I do not recognize that command. Use /help to see the available commands.');
  }
}

function contextMessages(messages: TelegramAiMessage[]): TelegramAiMessage[] {
  const selected: TelegramAiMessage[] = [];
  let characters = 0;
  for (const message of [...messages].reverse()) {
    if (selected.length >= 30 || characters >= 48_000) break;
    const content = message.content.slice(-12_000);
    selected.push({ ...message, content });
    characters += content.length;
  }
  return selected.reverse();
}

async function sendAssistantResponse(chatId: string | number, content: string, model: string): Promise<void> {
  const safeContent = content.trim() || 'The model returned an empty response. Please try again.';
  const chunks = splitTelegramText(safeContent, MAX_TELEGRAM_TEXT - 100);
  for (let index = 0; index < chunks.length; index += 1) {
    const prefix = index === 0 ? `Sam's AI · ${model}\n\n` : '';
    await sendTelegramPlainText(String(chatId), prefix + chunks[index]);
  }
}

export async function handleTelegramAiText(chatId: string | number, telegramUserId: string, text: string): Promise<void> {
  const trimmedText = text.trim();
  if (!trimmedText) return;
  if (trimmedText.startsWith('/')) {
    await handleTelegramAiCommand(chatId, telegramUserId, trimmedText);
    return;
  }

  const state = await getTelegramAiChatState(telegramUserId);
  const conversation = activeConversation(state);
  const now = Date.now();
  const userMessage: TelegramAiMessage = { role: 'user', content: trimmedText, timestamp: now };
  conversation.messages.push(userMessage);
  if (conversation.title === 'New chat') conversation.title = trimmedText.replace(/\s+/g, ' ').slice(0, 55);
  conversation.updatedAt = now;
  await saveTelegramAiChatState(state);

  let answer: string;
  let answerModel: string;
  try {
    const currentDate = getTraditionalDayDate(new Date(), 'Africa/Addis_Ababa');
    const [tasks, sections] = await Promise.all([
      getTasksFromDb(currentDate),
      getSectionsFromDb(),
    ]);
    const sectionNames = new Map(sections.map(section => [section.id, section.name]));
    const ownerSession = await createSessionToken('owner', 60 * 60 * 1000);
    const requestedProvider = state.selectedModel === 'system' ? undefined : state.selectedModel;
    const response = await handleSamAIChat(new Request('https://sams-space.local/api/ai/chat', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerSession}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: contextMessages(conversation.messages).map(message => ({ role: message.role, content: message.content })),
        context: {
          currentDate,
          todayTasks: tasks.map(task => ({ ...task, sectionName: sectionNames.get(task.sectionId) || task.sectionId })),
          sections,
        },
        preferredProvider: requestedProvider,
        stream: false,
      }),
    }));
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.ok) {
      throw new Error(result?.error || `Sam's AI returned HTTP ${response.status}.`);
    }
    answer = String(result.message?.content || 'Sam’s AI returned an empty response.');
    answerModel = String(result.model || result.provider || getTelegramAiProviderChoiceName(state.selectedModel));
  } catch (error) {
    const internalMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[Telegram AI] Error generating reply:', internalMessage);
    const publicError =
      internalMessage.includes("Sam's AI returned") ||
      internalMessage.toLowerCase().includes('unavailable') ||
      internalMessage.toLowerCase().includes('rate')
        ? internalMessage
        : 'Sam’s AI is temporarily unavailable. Please try again shortly.';
    await sendTelegramPlainText(String(chatId), publicError);
    return;
  }

  const assistantMessage: TelegramAiMessage = {
    role: 'assistant',
    content: answer,
    model: answerModel,
    timestamp: Date.now(),
  };
  conversation.messages.push(assistantMessage);
  conversation.updatedAt = assistantMessage.timestamp;
  conversation.model = answerModel;
  await saveTelegramAiChatState(state);
  try {
    await sendAssistantResponse(chatId, answer, answerModel);
  } catch (error) {
    console.warn('[Telegram AI] The reply was saved but could not be delivered to Telegram:', error instanceof Error ? error.message : 'Unknown error');
  }
}

export async function handleTelegramAiCallback(
  chatId: string | number,
  telegramUserId: string,
  callbackQueryId: string,
  data: string,
): Promise<void> {
  const parts = data.split(':');
  if (parts[0] !== 'tgai') {
    await answerTelegramCallback(callbackQueryId, 'That button is no longer available.');
    return;
  }
  await answerTelegramCallback(callbackQueryId);
  if (parts[1] === 'models') {
    await sendTelegramModelPicker(chatId, telegramUserId, Number(parts[2]) || 0);
    return;
  }
  if (parts[1] === 'model') {
    const rawSelection = parts.slice(2).join(':');
    if (!TELEGRAM_AI_PROVIDER_SELECTIONS.includes(rawSelection as TelegramAiProviderSelection)) {
      await sendTelegramMessageWithFallback(String(chatId), 'That provider is unavailable. Open /model and choose a configured website AI provider.');
      return;
    }
    const selectedProvider = normalizeProviderSelection(rawSelection);
    const choice = getTelegramAiProviderChoices().find(item => item.id === selectedProvider);
    if (!choice) {
      await sendTelegramMessageWithFallback(String(chatId), 'That provider is unavailable. Open /model and choose a configured website AI provider.');
      return;
    }
    const state = await getTelegramAiChatState(telegramUserId);
    state.selectedModel = choice.id;
    const conversation = activeConversation(state);
    conversation.model = choice.name;
    await saveTelegramAiChatState(state);
    await sendTelegramMessageWithFallback(String(chatId), `Switched to ${escapeTelegramHtml(choice.name)}. Your current conversation is unchanged.`);
    return;
  }
  if (parts[1] === 'historypage') {
    await sendHistory(chatId, telegramUserId, Number(parts[2]) || 0);
    return;
  }
  if (parts[1] === 'history') {
    const state = await getTelegramAiChatState(telegramUserId);
    await sendConversationHistory(chatId, state, parts.slice(2).join(':'));
    return;
  }
  if (parts[1] === 'historychat') {
    const state = await getTelegramAiChatState(telegramUserId);
    await sendConversationHistory(chatId, state, parts[2] || '', Number(parts[3]) || 0);
    return;
  }
  if (parts[1] === 'new') {
    await startNewConversation(chatId, telegramUserId);
    return;
  }
  if (parts[1] === 'help') {
    await sendHelp(chatId);
    return;
  }
}
