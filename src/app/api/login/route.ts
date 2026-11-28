import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createSessionToken, getSessionCookieOptions, SESSION_COOKIE_NAME, WEB_SESSION_TTL_MS } from '@/lib/server/auth';
import {
  checkPersistentRateLimit,
  clearPersistentRateLimit,
  extractLoginClientIp,
  recordPersistentFailedAttempt,
} from '@/lib/server/loginRateLimit';
import { isBlockedMobileUserAgent } from '@/lib/server/clientGuard';

function safePasswordEquals(input: string, expected: string): boolean {
  const a = createHash('sha256').update(input, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  try {
    if (isBlockedMobileUserAgent(req.headers.get('user-agent'))) {
      return NextResponse.json(
        { error: 'Flutter and mobile clients are disabled on this service.', code: 'FLUTTER_CLIENT_BLOCKED' },
        { status: 403 }
      );
    }

    const ip = extractLoginClientIp(req);
    const rateCheck = await checkPersistentRateLimit(ip);
    if (!rateCheck.allowed) {
      const waitMinutes = Math.max(1, Math.ceil(rateCheck.retryAfterMs / (60 * 1000)));
      return NextResponse.json(
        { error: `Too many wrong attempts. Please wait ${waitMinutes} minutes before trying again.` },
        { status: 429 }
      );
    }

    const body = await req.json();
    const { password } = body || {};
    const expectedPassword = process.env.APP_PASSWORD?.trim() || '';

    if (!expectedPassword) {
      return NextResponse.json(
        { error: 'Server authentication is not configured (APP_PASSWORD missing).' },
        { status: 500 }
      );
    }

    if (typeof password !== 'string' || !password || !safePasswordEquals(password, expectedPassword)) {
      const failInfo = await recordPersistentFailedAttempt(ip);
      const remainingMsg = failInfo.remainingAttempts > 0
        ? `${failInfo.remainingAttempts} attempts remaining.`
        : 'Account locked for 15 minutes.';
      return NextResponse.json(
        { error: `Invalid password. ${remainingMsg}` },
        { status: 401 }
      );
    }

    await clearPersistentRateLimit(ip);
    const token = await createSessionToken();

    const response = NextResponse.json({
      ok: true,
      token,
      message: 'Logged in successfully.',
    });

    const { secure, sameSite } = getSessionCookieOptions(req);
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure,
      sameSite,
      path: '/',
      maxAge: Math.floor(WEB_SESSION_TTL_MS / 1000),
    });

    return response;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
