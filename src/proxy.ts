import { NextResponse, type NextRequest } from 'next/server';
import {
  evaluateClientRequest,
  getCorsHeaders,
  WEB_CLIENT_HEADER,
} from '@/lib/server/clientGuard';

const CORS_METHODS = 'GET, POST, PUT, DELETE, OPTIONS, PATCH';

export function proxy(request: NextRequest) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const corsHeaders = getCorsHeaders(request, CORS_METHODS);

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
      {
        status: guard.status || 403,
        headers: {
          ...corsHeaders,
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  // Handle preflight OPTIONS request
  if (request.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  const response = NextResponse.next();
  for (const [headerName, headerValue] of Object.entries(corsHeaders)) {
    response.headers.set(headerName, headerValue);
  }

  return response;
}

export const config = {
  matcher: ['/api/:path*', '/health'],
};
