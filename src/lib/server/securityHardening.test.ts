import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SafeRichText } from '@/components/Common/SafeRichText';
import { createSessionToken } from './auth';

describe('Security Hardening & Misleading-Error Regression Suite', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'security-test-secret-key-at-least-32-chars');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('rejects unauthenticated requests on voice and AI routes and avoids wildcard CORS', async () => {
    const reqInit = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ text: 'hello', prompt: 'draw moon', command: 'list tasks' }),
    };

    const routes = [
      (await import('@/app/api/ai/voice-assistant/route')).POST,
      (await import('@/app/api/voice/synthesize/route')).POST,
      (await import('@/app/api/ai/freellm/transcribe/route')).POST,
      (await import('@/app/api/ai/freellm/generate-image/route')).POST,
      (await import('@/app/api/ai/freellm/generate-video/route')).POST,
      (await import('@/app/api/ai/freellm/speech/route')).POST,
    ];

    for (const handler of routes) {
      const res = await handler(new Request('https://planner.example/api/test', reqInit) as never);
      expect(res.status).toBe(401);
      expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
    }

    const voiceConfigGet = (await import('@/app/api/voice/config/route')).GET;
    const configRes = await voiceConfigGet(new Request('https://planner.example/api/voice/config') as never);
    expect(configRes.status).toBe(401);

    const statusGet = (await import('@/app/api/ai/freellm/status/route')).GET;
    const statusRes = await statusGet(new Request('https://planner.example/api/ai/freellm/status') as never);
    expect(statusRes.status).toBe(401);
    expect(statusRes.headers.get('access-control-allow-origin')).not.toBe('*');
  });

  it('fails closed on /api/cron/briefs when secret is unset or wrong', async () => {
    vi.stubEnv('BOOKS_CRON_SECRET', '');
    vi.stubEnv('BRIEFS_CRON_SECRET', '');
    const { GET, POST } = await import('@/app/api/cron/briefs/route');

    const getRes = await GET(new Request('https://planner.example/api/cron/briefs'));
    const postRes = await POST(new Request('https://planner.example/api/cron/briefs', { method: 'POST' }));
    expect(getRes.status).toBe(401);
    expect(postRes.status).toBe(401);

    vi.stubEnv('BRIEFS_CRON_SECRET', 'super-secret-cron-token');
    const badBearer = await POST(
      new Request('https://planner.example/api/cron/briefs', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token' },
      }),
    );
    expect(badBearer.status).toBe(401);
  });

  it('fails closed in production webhook when TELEGRAM_WEBHOOK_SECRET is unset and rejects invalid token', async () => {
    vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', '');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    const { POST } = await import('@/app/api/telegram/webhook/route');

    const unconfigured = await POST(new Request('https://planner.example/api/telegram/webhook', { method: 'POST' }));
    expect(unconfigured.status).toBe(503);

    vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', 'expected-secret');
    const wrongHeader = await POST(
      new Request('https://planner.example/api/telegram/webhook', {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': 'bad-secret' },
      }),
    );
    expect(wrongHeader.status).toBe(401);
  });

  it('refuses hardcoded default login password and avoids Secure cookies on HTTP localhost CLIENT_URL', async () => {
    vi.stubEnv('APP_PASSWORD', '');
    vi.stubEnv('CLIENT_URL', 'http://localhost:3000');
    vi.stubEnv('NODE_ENV', 'development');
    const { POST } = await import('@/app/api/login/route');

    const missingEnvRes = await POST(
      new Request('http://localhost:3000/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/130.0' },
        body: JSON.stringify({ password: 'sami@0334' }),
      }) as never,
    );
    expect(missingEnvRes.status).toBe(500);

    vi.stubEnv('APP_PASSWORD', 'real-test-pass');
    const okRes = await POST(
      new Request('http://localhost:3000/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/130.0' },
        body: JSON.stringify({ password: 'real-test-pass' }),
      }) as never,
    );
    expect(okRes.status).toBe(200);
    const setCookie = okRes.headers.get('set-cookie') || '';
    expect(setCookie).toContain('np_session=');
    expect(setCookie).not.toMatch(/;\s*Secure/i);
  });

  it('returns 400 on non-numeric markdown page range params', async () => {
    const token = await createSessionToken('owner');
    vi.doMock('@/lib/server/books', () => ({
      getBook: vi.fn(async () => ({
        id: 'b1',
        userId: 'owner',
        title: 'Test Book',
        author: 'Author',
        startPage: 1,
        endPage: 10,
      })),
      getBookMarkdown: vi.fn(),
      getBookMarkdownRange: vi.fn(),
      listBookPages: vi.fn(),
      updateBookMarkdown: vi.fn(),
    }));
    const { GET } = await import('@/app/api/books/[id]/markdown/route');

    const res = await GET(
      new Request('http://localhost/api/books/b1/markdown?from=abc&to=5', {
        headers: { authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: 'b1' }) },
    );
    expect(res.status).toBe(400);
  });

  it('propagates Neon Postgres errors in createTaskInDb instead of returning ok: true', async () => {
    const failingSql = Object.assign(
      vi.fn(async (strings: TemplateStringsArray) => {
        const sqlText = strings.join(' ');
        if (sqlText.includes('SELECT * FROM sections')) {
          return [{ id: 'sec-1', name: 'Deep Work', color: '#fff', icon: 'Zap', order: 0, updated_at: 1, deleted: false, is_sample: false, server_seq: 1 }];
        }
        if (sqlText.includes('SELECT * FROM tasks')) {
          return [];
        }
        if (sqlText.includes('INSERT INTO tasks')) {
          throw new Error('simulated postgres write constraint failure');
        }
        return [];
      }),
      {},
    );

    vi.doMock('./neon', () => ({
      getDb: () => failingSql,
      ensureSchema: vi.fn(async () => undefined),
    }));

    const { createTaskInDb } = await import('./tasks');
    const result = await createTaskInDb({
      title: 'Postgres Failure Task',
      category: 'Deep Work',
      date: '2026-10-10',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('simulated postgres write constraint failure');
  });

  it('neutralizes stored XSS payloads inside SafeRichText while keeping safe inline tags', () => {
    const html = renderToStaticMarkup(
      React.createElement(SafeRichText, {
        text: '<b>Safe</b> <img src=x onerror="alert(1)"><script>alert(2)</script> <span style="color:#c8dda0" onclick="evil()">Colored</span>',
      }),
    );

    expect(html).toContain('<strong>Safe</strong>');
    expect(html).toContain('<span style="color:#c8dda0">Colored</span>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onclick=');
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('uses omitted credentials, trimmed base URL, and Bearer/client headers for cross-origin Vercel to Render calls', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '"https://planner-backend.onrender.com/"');
    const storage = new Map<string, string>();
    vi.stubGlobal('window', { location: { origin: 'https://planner-frontend.vercel.app', href: 'https://planner-frontend.vercel.app/' } });
    const storageMock = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, val: string) => storage.set(key, val),
      removeItem: (key: string) => storage.delete(key),
    };
    vi.stubGlobal('localStorage', storageMock);
    vi.stubGlobal('sessionStorage', storageMock);

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const { apiFetch, getApiUrl, WEB_CLIENT_HEADER, WEB_CLIENT_KEY } = await import('@/lib/api/apiClient');
    expect(getApiUrl('/api/login')).toBe('https://planner-backend.onrender.com/api/login');

    await apiFetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test' }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [loginUrl, loginOpts] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(loginUrl).toBe('https://planner-backend.onrender.com/api/login');
    expect(loginOpts.credentials).toBe('omit');
    expect((loginOpts.headers as Headers).get(WEB_CLIENT_HEADER)).toBe(WEB_CLIENT_KEY);

    storage.set('np_session_token', 'tok-123');
    await apiFetch('/api/auth/verify');
    const [, verifyOpts] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(verifyOpts.credentials).toBe('omit');
    expect((verifyOpts.headers as Headers).get('Authorization')).toBe('Bearer tok-123');
  });
});
