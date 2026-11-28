import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, recordFailedAttempt, clearRateLimit, createSessionToken, SESSION_COOKIE_NAME } from '@/lib/server/auth';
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

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
               req.headers.get('x-real-ip') ||
               '127.0.0.1';

    const rateCheck = checkRateLimit(ip);
    if (!rateCheck.allowed) {
      const waitMinutes = Math.ceil(rateCheck.retryAfterMs / (60 * 1000));
      return NextResponse.json(
        { error: `Too many wrong attempts. Please wait ${waitMinutes} minutes before trying again.` },
        { status: 429 }
      );
    }

    const body = await req.json();
    const { password } = body || {};
    const configuredPassword = process.env.APP_PASSWORD?.trim();
    const expectedPassword = configuredPassword || (
      process.env.NODE_ENV === 'production' && !process.env.VITEST
        ? ''
        : 'sami@0334'
    );

    if (!expectedPassword) {
      return NextResponse.json(
        { error: 'Server authentication is not configured (APP_PASSWORD missing).' },
        { status: 500 }
      );
    }

    if (typeof password !== 'string' || !password || !safePasswordEquals(password, expectedPassword)) {
      const failInfo = recordFailedAttempt(ip);
      const remainingMsg = failInfo.remainingAttempts > 0
        ? `${failInfo.remainingAttempts} attempts remaining.`
        : 'Account locked for 15 minutes.';
      return NextResponse.json(
        { error: `Invalid password. ${remainingMsg}` },
        { status: 401 }
      );
    }

    clearRateLimit(ip);
    const token = await createSessionToken();

    const response = NextResponse.json({
      ok: true,
      token,
      message: 'Logged in successfully.',
    });

    const isCrossDomain = Boolean(process.env.CLIENT_URL);
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || isCrossDomain,
      sameSite: isCrossDomain ? 'none' : 'lax',
      path: '/',
      maxAge: 10 * 365 * 24 * 60 * 60, // 10 years (lifetime web cookie)
    });

    return response;
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
