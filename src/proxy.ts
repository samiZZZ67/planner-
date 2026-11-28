import { NextResponse, type NextRequest } from 'next/server';
import {
  evaluateClientRequest,
  getAllowedOrigins,
  isOriginPermitted,
  WEB_CLIENT_HEADER,
} from '@/lib/server/clientGuard';

export function proxy(request: NextRequest) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const allowedOrigins = getAllowedOrigins();
  const isAllowed = isOriginPermitted(origin, host);

  const guard = evaluateClientRequest({
    pathname: request.nextUrl.pathname,
    method: request.method,
    userAgent: request.headers.get('user-agent'),
    origin,
    host,
    clientHeader: request.headers.get(WEB_CLIENT_HEADER),
    platformHint: [
      request.headers.get('x-client-type'),
      request.headers.get('x-app-platform'),
      request.headers.get('x-mobile-app'),
    ]
      .filter(Boolean)
      .join(' '),
    cookieHeader: request.headers.get('cookie'),
  });

  if (!guard.allowed) {
    return NextResponse.json(
      { error: guard.reason || 'Forbidden', code: guard.code || 'CLIENT_BLOCKED' },
      { status: guard.status || 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const allowOriginHeader = isAllowed
    ? origin || (allowedOrigins.includes('*') ? '*' : allowedOrigins[0])
    : allowedOrigins[0] || '*';

  // Handle preflight OPTIONS request
  if (request.method === 'OPTIONS') {
    const preflightHeaders = new Headers();
    preflightHeaders.set('Access-Control-Allow-Origin', allowOriginHeader);
    preflightHeaders.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    preflightHeaders.set(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-session-token, x-samsspace-client',
    );
    preflightHeaders.set('Access-Control-Allow-Credentials', 'true');
    preflightHeaders.set('Access-Control-Max-Age', '86400');
    return new NextResponse(null, { status: 204, headers: preflightHeaders });
  }

  const response = NextResponse.next();
  response.headers.set('Access-Control-Allow-Origin', allowOriginHeader);
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  response.headers.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-session-token, x-samsspace-client',
  );
  response.headers.set('Access-Control-Allow-Credentials', 'true');

  return response;
}

export const config = {
  matcher: ['/api/:path*', '/health'],
};
