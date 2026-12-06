import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { proxy } from '@/proxy';
import {
  evaluateClientRequest,
  getCorsHeaders,
  getExpectedWebClientKey,
  WEB_CLIENT_HEADER,
} from './clientGuard';

const prevClientUrl = process.env.CLIENT_URL;

afterEach(() => {
  if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
  else process.env.CLIENT_URL = prevClientUrl;
});

describe('Web-only Client Guard (blocking Flutter & unauthorized callers)', () => {
  it('blocks Dart/Flutter User-Agents on API, auth, health, and cron routes', () => {
    const blockedAgents = [
      'Dart/3.4 (dart:io)',
      'Flutter/3.22',
      'okhttp/4.12.0',
      'SamSpace/1.0 CFNetwork/1408.0.4 Darwin/22.6.0',
    ];

    for (const ua of blockedAgents) {
      expect(evaluateClientRequest({
        pathname: '/api/login',
        method: 'POST',
        userAgent: ua,
      })).toMatchObject({ allowed: false, status: 403, code: 'FLUTTER_CLIENT_BLOCKED' });

      expect(evaluateClientRequest({
        pathname: '/api/sync',
        method: 'POST',
        userAgent: ua,
        clientHeader: getExpectedWebClientKey(),
      })).toMatchObject({ allowed: false, status: 403, code: 'FLUTTER_CLIENT_BLOCKED' });
    }
  });

  it('blocks API calls that spoof a browser User-Agent but lack the web client header', () => {
    const spoofedRes = evaluateClientRequest({
      pathname: '/api/sync',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Linux; Android 14)',
    });
    expect(spoofedRes).toMatchObject({ allowed: false, status: 403, code: 'WEB_CLIENT_REQUIRED' });

    const loginWithoutHeader = evaluateClientRequest({
      pathname: '/api/login',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });
    expect(loginWithoutHeader).toMatchObject({ allowed: false, status: 403, code: 'WEB_CLIENT_REQUIRED' });
  });

  it('allows official web browser calls with WEB_CLIENT_HEADER and same-origin media GETs with np_session cookie', () => {
    const webSync = evaluateClientRequest({
      pathname: '/api/sync',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
      clientHeader: getExpectedWebClientKey(),
    });
    expect(webSync).toEqual({ allowed: true });

    const mediaImgLoad = evaluateClientRequest({
      pathname: '/api/files/photo-123',
      method: 'GET',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      cookieHeader: 'np_session=abc.123',
    });
    expect(mediaImgLoad).toEqual({ allowed: true });

    const assetLoad = evaluateClientRequest({
      pathname: '/api/books/book-1/assets/images/fig.png',
      method: 'GET',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/130.0',
      cookieHeader: 'np_session=abc.123',
    });
    expect(assetLoad).toEqual({ allowed: true });
  });

  it('enforces allowed Origin when CLIENT_URL is configured while keeping same-origin host allowed', () => {
    process.env.CLIENT_URL = 'https://planner-web.vercel.app';

    expect(evaluateClientRequest({
      pathname: '/api/login',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
      origin: 'https://evil-client.example.com',
      host: 'planner-26cd.onrender.com',
      clientHeader: getExpectedWebClientKey(),
    })).toMatchObject({ allowed: false, status: 403, code: 'ORIGIN_BLOCKED' });

    expect(evaluateClientRequest({
      pathname: '/api/login',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
      origin: 'https://planner-web.vercel.app',
      host: 'planner-26cd.onrender.com',
      clientHeader: getExpectedWebClientKey(),
    })).toEqual({ allowed: true });

    // Same-origin Telegram Mini App / direct Render domain access stays permitted
    expect(evaluateClientRequest({
      pathname: '/api/telegram/mini-app/auth',
      method: 'POST',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36',
      origin: 'https://planner-26cd.onrender.com',
      host: 'planner-26cd.onrender.com',
      clientHeader: getExpectedWebClientKey(),
    })).toEqual({ allowed: true });
  });

  it('allows legitimate health checks, cron triggers, and Telegram webhooks when non-mobile', () => {
    expect(evaluateClientRequest({ pathname: '/health', method: 'GET', userAgent: 'Render/1.0' })).toEqual({ allowed: true });
    expect(evaluateClientRequest({ pathname: '/api/internal/cron/tick', method: 'POST', userAgent: 'node' })).toEqual({ allowed: true });
    expect(evaluateClientRequest({ pathname: '/api/telegram/webhook', method: 'POST', userAgent: 'TelegramBot' })).toEqual({ allowed: true });
    expect(WEB_CLIENT_HEADER).toBe('x-samsspace-client');
  });

  it('supports quoted/wildcard Vercel origins, x-forwarded-host, and attaches CORS on proxy 403 and OPTIONS', () => {
    process.env.CLIENT_URL = '"https://planner-web.vercel.app/", https://*.vercel.app';

    expect(evaluateClientRequest({
      pathname: '/api/login',
      method: 'POST',
      userAgent: 'Mozilla/5.0 Chrome/130.0',
      origin: 'https://planner-git-main-sam.vercel.app',
      host: 'planner-26cd.onrender.com',
      clientHeader: getExpectedWebClientKey(),
    })).toEqual({ allowed: true });

    expect(evaluateClientRequest({
      pathname: '/api/login',
      method: 'POST',
      userAgent: 'Mozilla/5.0 Chrome/130.0',
      origin: 'https://evil-vercel.app',
      host: 'planner-26cd.onrender.com',
      clientHeader: getExpectedWebClientKey(),
    })).toMatchObject({ allowed: false, status: 403, code: 'ORIGIN_BLOCKED' });

    const corsFromProxyHost = getCorsHeaders({
      headers: {
        get: (name: string) => {
          const map: Record<string, string> = {
            origin: 'https://planner-26cd.onrender.com',
            'x-forwarded-host': 'planner-26cd.onrender.com, 10.0.0.1',
          };
          return map[name.toLowerCase()] ?? null;
        },
      },
    });
    expect(corsFromProxyHost['Access-Control-Allow-Origin']).toBe('https://planner-26cd.onrender.com');
    expect(corsFromProxyHost['Access-Control-Allow-Credentials']).toBe('true');

    // Never emit wildcard * or credentials when Origin header is absent
    delete process.env.CLIENT_URL;
    const noOriginHeaders = getCorsHeaders({ headers: { get: () => null } });
    expect(noOriginHeaders['Access-Control-Allow-Origin']).toBeUndefined();
    expect(noOriginHeaders['Access-Control-Allow-Credentials']).toBeUndefined();

    // When CLIENT_URL is unset and an Origin header IS sent, echo exact Origin safely
    const echoOriginHeaders = getCorsHeaders({
      headers: { get: (name: string) => (name.toLowerCase() === 'origin' ? 'https://any-web.vercel.app' : null) },
    });
    expect(echoOriginHeaders['Access-Control-Allow-Origin']).toBe('https://any-web.vercel.app');
    expect(echoOriginHeaders['Access-Control-Allow-Credentials']).toBe('true');

    // Proxy must include CORS headers on OPTIONS preflight AND permitted-origin 403 errors
    process.env.CLIENT_URL = 'https://*.vercel.app';
    const preflightRes = proxy(new NextRequest('https://planner-26cd.onrender.com/api/login', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://planner-preview.vercel.app',
        'user-agent': 'Mozilla/5.0 Chrome/130.0',
      },
    }));
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get('access-control-allow-origin')).toBe('https://planner-preview.vercel.app');
    expect(preflightRes.headers.get('access-control-allow-credentials')).toBe('true');

    const blockedRes = proxy(new NextRequest('https://planner-26cd.onrender.com/api/login', {
      method: 'POST',
      headers: {
        origin: 'https://planner-preview.vercel.app',
        'user-agent': 'Mozilla/5.0 Chrome/130.0',
      },
    }));
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.headers.get('access-control-allow-origin')).toBe('https://planner-preview.vercel.app');
  });
});
