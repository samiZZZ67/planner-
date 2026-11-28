import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateClientRequest,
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
    expect(evaluateClientRequest({ pathname: '/api/cron/books', method: 'POST', userAgent: 'node' })).toEqual({ allowed: true });
    expect(evaluateClientRequest({ pathname: '/api/telegram/webhook', method: 'POST', userAgent: 'TelegramBot' })).toEqual({ allowed: true });
    expect(WEB_CLIENT_HEADER).toBe('x-samsspace-client');
  });
});
