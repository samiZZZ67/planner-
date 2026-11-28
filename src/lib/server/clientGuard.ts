export const WEB_CLIENT_HEADER = 'x-samsspace-client';
const DEFAULT_WEB_CLIENT_KEY = 'samsspace-web-only';

const BLOCKED_MOBILE_UA_REGEX = /\b(?:dart|flutter|dio|cfnetwork|okhttp|alamofire|dalvik|reactnative|expo)\b/i;
const BLOCKED_PLATFORM_HINT_REGEX = /\b(?:dart|flutter|mobile|android-app|ios-app|apk)\b/i;
const BROWSER_UA_HINT_REGEX = /\b(?:mozilla|chrome|crios|firefox|fxios|safari|edg|opera|webkit|gecko|telegram)\b/i;

const EXEMPT_SERVER_PATHS = ['/health', '/api/health', '/api/telegram/webhook'];

export function getExpectedWebClientKey(): string {
  return (
    process.env.WEB_CLIENT_KEY?.trim() ||
    process.env.NEXT_PUBLIC_WEB_CLIENT_KEY?.trim() ||
    DEFAULT_WEB_CLIENT_KEY
  );
}

export function getAllowedOrigins(): string[] {
  const raw = process.env.CLIENT_URL || '';
  if (!raw.trim()) return ['*'];
  return raw
    .split(',')
    .map(origin => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function isOriginPermitted(
  origin: string | null | undefined,
  requestHost?: string | null,
): boolean {
  const allowed = getAllowedOrigins();
  if (allowed.includes('*') || !origin) return true;
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  if (allowed.includes(cleanOrigin)) return true;

  const renderUrl = process.env.RENDER_EXTERNAL_URL?.trim().replace(/\/+$/, '');
  if (renderUrl && cleanOrigin === renderUrl) return true;

  if (requestHost) {
    try {
      const originUrl = new URL(cleanOrigin);
      if (originUrl.host.toLowerCase() === requestHost.trim().toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function isBlockedMobileUserAgent(userAgent: string | null | undefined): boolean {
  return BLOCKED_MOBILE_UA_REGEX.test(String(userAgent || ''));
}

function isSafeBrowserMediaGet(pathname: string, method: string, cookieHeader: string): boolean {
  if (!['GET', 'HEAD'].includes(method.toUpperCase())) return false;
  if (!/\bnp_session=/.test(cookieHeader)) return false;
  return (
    /^\/api\/files(?:\/|$)/.test(pathname) ||
    /^\/api\/books\/[^/]+\/(?:assets|markdown|pdf)(?:\/|$)/.test(pathname)
  );
}

function isExemptServerEndpoint(pathname: string): boolean {
  if (EXEMPT_SERVER_PATHS.includes(pathname)) return true;
  return pathname.startsWith('/api/cron/');
}

export interface ClientGuardInput {
  pathname: string;
  method: string;
  userAgent?: string | null;
  origin?: string | null;
  host?: string | null;
  clientHeader?: string | null;
  platformHint?: string | null;
  cookieHeader?: string | null;
}

export interface ClientGuardDecision {
  allowed: boolean;
  status?: number;
  code?: string;
  reason?: string;
}

export function evaluateClientRequest(input: ClientGuardInput): ClientGuardDecision {
  const method = (input.method || 'GET').toUpperCase();
  const userAgent = String(input.userAgent || '');
  const platformHint = String(input.platformHint || '');

  // Always block Dart/Flutter/mobile HTTP clients on every endpoint.
  if (isBlockedMobileUserAgent(userAgent) || BLOCKED_PLATFORM_HINT_REGEX.test(platformHint)) {
    return {
      allowed: false,
      status: 403,
      code: 'FLUTTER_CLIENT_BLOCKED',
      reason: 'Flutter and mobile clients are disabled on this service.',
    };
  }

  if (method === 'OPTIONS') {
    if (!isOriginPermitted(input.origin, input.host)) {
      return {
        allowed: false,
        status: 403,
        code: 'ORIGIN_BLOCKED',
        reason: 'Origin is not permitted.',
      };
    }
    return { allowed: true };
  }

  if (isExemptServerEndpoint(input.pathname)) {
    return { allowed: true };
  }

  if (!input.pathname.startsWith('/api/')) {
    return { allowed: true };
  }

  if (!isOriginPermitted(input.origin, input.host)) {
    return {
      allowed: false,
      status: 403,
      code: 'ORIGIN_BLOCKED',
      reason: 'Origin is not permitted.',
    };
  }

  // Protected web API calls require a browser User-Agent plus either the web client header
  // or a same-site browser media cookie load.
  if (!userAgent || !BROWSER_UA_HINT_REGEX.test(userAgent)) {
    return {
      allowed: false,
      status: 403,
      code: 'WEB_BROWSER_REQUIRED',
      reason: 'Only the official web browser client is permitted.',
    };
  }

  const expectedKey = getExpectedWebClientKey();
  const hasWebClientHeader = Boolean(input.clientHeader && input.clientHeader.trim() === expectedKey);
  const hasMediaCookie = isSafeBrowserMediaGet(
    input.pathname,
    method,
    String(input.cookieHeader || ''),
  );

  if (!hasWebClientHeader && !hasMediaCookie) {
    return {
      allowed: false,
      status: 403,
      code: 'WEB_CLIENT_REQUIRED',
      reason: 'Missing web application client verification header.',
    };
  }

  return { allowed: true };
}
