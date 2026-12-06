export const WEB_CLIENT_HEADER = 'x-samsspace-client';
const DEFAULT_WEB_CLIENT_KEY = 'samsspace-web-only';

const BLOCKED_MOBILE_UA_REGEX = /\b(?:dart|flutter|dio|cfnetwork|okhttp|alamofire|dalvik|reactnative|expo)\b/i;
const BLOCKED_PLATFORM_HINT_REGEX = /\b(?:dart|flutter|mobile|android-app|ios-app|apk)\b/i;
const BROWSER_UA_HINT_REGEX = /\b(?:mozilla|chrome|crios|firefox|fxios|safari|edg|opera|webkit|gecko|telegram)\b/i;

const EXEMPT_SERVER_PATHS = ['/health', '/api/health', '/api/telegram/webhook'];

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeOriginEntry(rawOrigin: string): string {
  const cleaned = stripSurroundingQuotes(rawOrigin).replace(/\/+$/, '');
  if (!cleaned || cleaned === '*') return cleaned;
  if (cleaned.includes('*')) {
    const match = cleaned.match(/^(https?):\/\/([^/]+)/i);
    return match ? `${match[1].toLowerCase()}://${match[2].toLowerCase()}` : cleaned.toLowerCase();
  }
  try {
    return new URL(cleaned).origin.toLowerCase();
  } catch {
    return cleaned.toLowerCase();
  }
}

function extractFirstHost(hostHeader: string | null | undefined): string {
  const raw = String(hostHeader || '').split(',')[0] || '';
  return stripSurroundingQuotes(raw).toLowerCase();
}

function wildcardOriginMatches(pattern: string, candidateOrigin: string): boolean {
  const normalizedPattern = normalizeOriginEntry(pattern);
  if (normalizedPattern === '*') return true;
  if (!normalizedPattern.includes('*')) return normalizedPattern === candidateOrigin;

  const escaped = normalizedPattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\*\\\./g, '(?:[a-z0-9-]+\\.)+')
    .replace(/\\\*/g, '[a-z0-9-]+');
  return new RegExp(`^${escaped}$`, 'i').test(candidateOrigin);
}

export function getExpectedWebClientKey(): string {
  return stripSurroundingQuotes(
    process.env.WEB_CLIENT_KEY?.trim() ||
    process.env.NEXT_PUBLIC_WEB_CLIENT_KEY?.trim() ||
    DEFAULT_WEB_CLIENT_KEY
  );
}

export function getAllowedOrigins(): string[] {
  const raw = process.env.CLIENT_URL || '';
  if (!raw.trim()) return ['*'];
  const parsed = raw
    .split(',')
    .map(normalizeOriginEntry)
    .filter(Boolean);
  return parsed.length > 0 ? parsed : ['*'];
}

export function isOriginPermitted(
  origin: string | null | undefined,
  requestHost?: string | null,
): boolean {
  const allowed = getAllowedOrigins();
  if (allowed.includes('*') || !origin) return true;
  const normalizedOrigin = normalizeOriginEntry(origin);
  if (!normalizedOrigin || normalizedOrigin === 'null') return false;
  if (allowed.some(pattern => wildcardOriginMatches(pattern, normalizedOrigin))) {
    return true;
  }

  const ownOriginCandidates = [
    process.env.RENDER_EXTERNAL_URL,
    process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}` : '',
    process.env.APP_URL,
    process.env.MOON_APP_URL,
  ]
    .map(value => (value ? normalizeOriginEntry(value) : ''))
    .filter(Boolean);
  if (ownOriginCandidates.includes(normalizedOrigin)) return true;

  const primaryHost = extractFirstHost(requestHost);
  if (primaryHost) {
    try {
      const originUrl = new URL(normalizedOrigin);
      if (originUrl.host.toLowerCase() === primaryHost) {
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
  return pathname.startsWith('/api/cron/') || pathname.startsWith('/api/internal/cron/');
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

export function getCorsHeaders(
  req?: { headers?: { get?: (name: string) => string | null } } | null,
  methods = 'GET, POST, OPTIONS',
): Record<string, string> {
  const rawOrigin = req?.headers?.get?.('origin')?.trim().replace(/\/+$/, '') || '';
  const host =
    req?.headers?.get?.('x-forwarded-host')?.trim() ||
    req?.headers?.get?.('host')?.trim() ||
    '';
  const allowed = getAllowedOrigins();
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': `Content-Type, Authorization, x-session-token, ${WEB_CLIENT_HEADER}`,
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };

  const normalizedOrigin = rawOrigin ? normalizeOriginEntry(rawOrigin) : '';
  if (normalizedOrigin && normalizedOrigin !== 'null' && isOriginPermitted(normalizedOrigin, host)) {
    // Echo the verified origin when credentialed/cross-origin browser requests are allowed.
    headers['Access-Control-Allow-Origin'] = normalizedOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    return headers;
  }

  const concreteFallback = allowed.find(entry => entry !== '*' && !entry.includes('*'));
  if (concreteFallback) {
    headers['Access-Control-Allow-Origin'] = concreteFallback;
  }
  return headers;
}
