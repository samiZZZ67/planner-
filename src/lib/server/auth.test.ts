import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createSessionToken,
  getSessionUser,
  verifySession,
  checkRateLimit,
  recordFailedAttempt,
  clearRateLimit,
} from './auth';

describe('Authoritative Master Password Auth System', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'vitest-session-secret-key-at-least-32-chars');
    clearRateLimit('127.0.0.1');
    clearRateLimit('192.168.1.100');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should generate a valid HMAC-SHA256 session token', async () => {
    const token = await createSessionToken('owner');
    expect(token).toBeDefined();
    expect(typeof token).toBe('string');
    expect(token.includes('.')).toBe(true);
  });

  it('should successfully verify token from Bearer authorization header', async () => {
    const token = await createSessionToken('owner');
    const fakeReq = {
      headers: {
        get: (name: string) => {
          if (name.toLowerCase() === 'authorization') return `Bearer ${token}`;
          return null;
        },
      },
    };

    const user = await getSessionUser(fakeReq);
    expect(user).not.toBeNull();
    expect(user?.authenticated).toBe(true);
    expect(user?.userId).toBe('owner');
    expect(user?.expiresAt).toBeGreaterThan(Date.now());

    const isValid = await verifySession(fakeReq);
    expect(isValid).toBe(true);
  });

  it('should accept non-expiring lifetime tokens with expiresAt: 0', async () => {
    const lifetimeToken = await createSessionToken('owner', 0);
    const fakeReq = {
      headers: {
        get: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${lifetimeToken}` : null),
      },
    };

    const user = await getSessionUser(fakeReq);
    expect(user).not.toBeNull();
    expect(user?.authenticated).toBe(true);
    expect(user?.expiresAt).toBe(0);

    const isValid = await verifySession(fakeReq);
    expect(isValid).toBe(true);
  });

  it('should reject tampered tokens', async () => {
    const token = await createSessionToken('owner');
    const tampered = token.slice(0, -4) + 'abcd';
    const fakeReq = {
      headers: {
        get: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${tampered}` : null),
      },
    };

    const user = await getSessionUser(fakeReq);
    expect(user).toBeNull();

    const isValid = await verifySession(fakeReq);
    expect(isValid).toBe(false);
  });

  it('should reject Flutter/Dart User-Agent requests even with a valid web token', async () => {
    const token = await createSessionToken('owner');
    const dartReq = {
      headers: {
        get: (name: string) => {
          const lower = name.toLowerCase();
          if (lower === 'authorization') return `Bearer ${token}`;
          if (lower === 'user-agent') return 'Dart/3.4 (dart:io)';
          return null;
        },
      },
    };

    expect(await getSessionUser(dartReq)).toBeNull();
    expect(await verifySession(dartReq)).toBe(false);
  });

  it('should reject previously issued legacy tokens lacking web epoch claims', async () => {
    const secret = process.env.SESSION_SECRET!;
    const legacyPayload = Buffer.from(JSON.stringify({
      authenticated: true,
      userId: 'owner',
      issuedAt: Date.now() - 10000,
      expiresAt: 0,
    })).toString('base64url');
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(legacyPayload));
    const sigHex = Array.from(new Uint8Array(sigBytes)).map(b => b.toString(16).padStart(2, '0')).join('');
    const legacyToken = `${legacyPayload}.${sigHex}`;

    const req = {
      headers: {
        get: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${legacyToken}` : null),
      },
    };

    expect(await getSessionUser(req)).toBeNull();
    expect(await verifySession(req)).toBe(false);
  });

  it('should rate limit repeated failed attempts', () => {
    const ip = '192.168.1.100';
    expect(checkRateLimit(ip).allowed).toBe(true);

    // Fail 5 times
    for (let i = 0; i < 5; i++) {
      recordFailedAttempt(ip);
    }

    const status = checkRateLimit(ip);
    expect(status.allowed).toBe(false);
    expect(status.retryAfterMs).toBeGreaterThan(0);

    // Clear rate limit
    clearRateLimit(ip);
    expect(checkRateLimit(ip).allowed).toBe(true);
  });

  it('should fail closed in production if SESSION_SECRET is unset', async () => {
    vi.stubEnv('SESSION_SECRET', '');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');

    await expect(createSessionToken('owner')).rejects.toThrow(/SESSION_SECRET/i);
  });
});
