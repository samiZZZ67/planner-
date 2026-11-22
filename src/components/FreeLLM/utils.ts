/**
 * FreeLLM pure utility functions — extracted from FreeLLMAssistant.
 */

import type { FreeLLMMessage } from './types';

export function getDefaultGreeting(): FreeLLMMessage {
  return {
    id: 'msg-greeting',
    role: 'assistant',
    content: 'Hi! What is on your mind?',
    timestamp: Date.now(),
    model: 'auto',
  };
}

export function generateConversationTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^[\s\p{P}]+/u, '')
    .replace(/[#*`_~]/g, '')
    .trim();
  if (!cleaned) return 'New Chat';
  const firstLine = cleaned.split('\n')[0].trim();
  if (firstLine.length <= 34) return firstLine;
  return firstLine.slice(0, 32) + '…';
}

export function formatConversationDate(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays === 0)   return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 1)   return 'Yesterday';
  if (diffDays < 7)     return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 60_000,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const abortFromCaller = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromCaller();
  else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const tid = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(tid);
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}

export function formatFetchError(err: unknown): string {
  const typedErr = err as { name?: string; message?: string };
  if (typedErr?.name === 'AbortError') {
    return '⏱️ Request timed out (60s). The FreeLLM API service may still be booting up. Please click Retry in a few moments.';
  }
  const msg = typedErr?.message || String(err);
  if (/unexpected token '<'/i.test(msg) || /<!doctype/i.test(msg) || /<html/i.test(msg)) {
    return '🔄 The external gateway returned a temporary page while initializing. Please send your message again or click Retry.';
  }
  if (/failed to fetch/i.test(msg) || err instanceof TypeError) {
    return '⚠️ Unable to reach the FreeLLM service endpoint. If your backend is waking from sleep, wait 30–50s and click Retry.';
  }
  return msg;
}
