import { NextResponse } from 'next/server';
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from '@/lib/server/auth';

export async function POST(req: Request) {
  const response = NextResponse.json({ ok: true, message: 'Logged out successfully.' });
  const { secure, sameSite } = getSessionCookieOptions(req);
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: '',
    httpOnly: true,
    secure,
    sameSite,
    path: '/',
    maxAge: 0,
  });
  return response;
}
