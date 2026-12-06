// server.js - Production Node.js server for Render & local deployment
// Features: process.env.PORT, 0.0.0.0 binding, strict web-only CORS/client guard, Socket.IO real-time sync, and fast /health check.

const { createServer } = require('http');
const { parse } = require('url');
const { createHmac, timingSafeEqual } = require('crypto');
const next = require('next');
const { Server: SocketIOServer } = require('socket.io');

const dev = process.env.NODE_ENV !== 'production';
const hostname = '0.0.0.0';
const port = parseInt(process.env.PORT || '3000', 10);

if (!process.env.CRON_SECRET?.trim() && !process.env.BOOKS_CRON_SECRET?.trim()) {
  console.warn('[Startup] CRON_SECRET is missing; /api/internal/cron/tick requests will be rejected.');
}

const WEB_CLIENT_HEADER = 'x-samsspace-client';
const EXPECTED_WEB_CLIENT_KEY = (
  process.env.WEB_CLIENT_KEY ||
  process.env.NEXT_PUBLIC_WEB_CLIENT_KEY ||
  'samsspace-web-only'
).trim();
const BLOCKED_MOBILE_UA = /\b(?:dart|flutter|dio|cfnetwork|okhttp|alamofire|dalvik|reactnative|expo)\b/i;
const BLOCKED_HINT = /\b(?:dart|flutter|mobile|android-app|ios-app|apk)\b/i;
const BROWSER_UA = /\b(?:mozilla|chrome|crios|firefox|fxios|safari|edg|opera|webkit|gecko|telegram)\b/i;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();
let nextReady = false;

function stripSurroundingQuotes(value) {
  const trimmed = String(value || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeOriginEntry(rawOrigin) {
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

function extractFirstHost(hostHeader) {
  const raw = String(hostHeader || '').split(',')[0] || '';
  return stripSurroundingQuotes(raw).toLowerCase();
}

function wildcardOriginMatches(pattern, candidateOrigin) {
  const normalizedPattern = normalizeOriginEntry(pattern);
  if (normalizedPattern === '*') return true;
  if (!normalizedPattern.includes('*')) return normalizedPattern === candidateOrigin;

  const escaped = normalizedPattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\*\\\./g, '(?:[a-z0-9-]+\\.)+')
    .replace(/\\\*/g, '[a-z0-9-]+');
  return new RegExp(`^${escaped}$`, 'i').test(candidateOrigin);
}

function parseAllowedOrigins() {
  const clientUrlEnv = process.env.CLIENT_URL || '';
  if (!clientUrlEnv.trim()) return ['*'];
  const parsed = clientUrlEnv
    .split(',')
    .map(normalizeOriginEntry)
    .filter(Boolean);
  return parsed.length > 0 ? parsed : ['*'];
}

function isOriginAllowed(origin, hostHeader) {
  const allowed = parseAllowedOrigins();
  if (allowed.includes('*') || !origin) return true;
  const normalizedOrigin = normalizeOriginEntry(origin);
  if (!normalizedOrigin || normalizedOrigin === 'null') return false;
  if (allowed.some((pattern) => wildcardOriginMatches(pattern, normalizedOrigin))) {
    return true;
  }

  const ownOriginCandidates = [
    process.env.RENDER_EXTERNAL_URL,
    process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}` : '',
    process.env.APP_URL,
    process.env.MOON_APP_URL,
  ]
    .map((value) => (value ? normalizeOriginEntry(value) : ''))
    .filter(Boolean);
  if (ownOriginCandidates.includes(normalizedOrigin)) return true;

  const primaryHost = extractFirstHost(hostHeader);
  if (primaryHost) {
    try {
      if (new URL(normalizedOrigin).host.toLowerCase() === primaryHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function applyHttpCorsHeaders(res, origin, hostHeader) {
  const allowed = parseAllowedOrigins();
  const normalizedOrigin = origin ? normalizeOriginEntry(origin) : '';

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-session-token, x-samsspace-client');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');

  if (normalizedOrigin && normalizedOrigin !== 'null' && isOriginAllowed(normalizedOrigin, hostHeader)) {
    res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return;
  }

  const concreteFallback = allowed.find((entry) => entry !== '*' && !entry.includes('*'));
  if (concreteFallback) {
    res.setHeader('Access-Control-Allow-Origin', concreteFallback);
  }
}

function isExemptPath(pathname) {
  return (
    pathname === '/health' ||
    pathname === '/api/health' ||
    pathname === '/api/telegram/webhook' ||
    pathname.startsWith('/api/cron/') ||
    pathname.startsWith('/api/internal/cron/')
  );
}

function isSafeBrowserMediaGet(pathname, method, cookieHeader) {
  if (!['GET', 'HEAD'].includes(String(method || 'GET').toUpperCase())) return false;
  if (!/\bnp_session=/.test(String(cookieHeader || ''))) return false;
  return (
    /^\/api\/files(?:\/|$)/.test(pathname) ||
    /^\/api\/books\/[^/]+\/(?:assets|markdown|pdf)(?:\/|$)/.test(pathname)
  );
}

function getSessionTokenFromCookie(cookieHeader) {
  const match = /(?:^|;\s*)np_session=([^;]+)/.exec(String(cookieHeader || ''));
  return match ? match[1] : '';
}

function getWebSessionExpiry(token) {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || !token) return null;

  const lastDot = token.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const payloadPart = token.slice(0, lastDot);
  const providedHex = token.slice(lastDot + 1);
  if (!/^[a-f0-9]{64}$/i.test(providedHex)) return null;

  const expected = createHmac('sha256', secret).update(payloadPart).digest();
  const provided = Buffer.from(providedHex, 'hex');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    const isValid = Boolean(
      payload?.authenticated === true &&
      payload?.client === 'web' &&
      payload?.ver === (process.env.SESSION_EPOCH?.trim() || 'web-only-v2') &&
      typeof payload.expiresAt === 'number' &&
      payload.expiresAt > Date.now()
    );
    return isValid ? payload.expiresAt : null;
  } catch {
    return null;
  }
}

function checkEdgeClientGuard(req, pathname) {
  const ua = String(req.headers['user-agent'] || '');
  const hint = [
    req.headers['x-client-type'],
    req.headers['x-app-platform'],
    req.headers['x-mobile-app'],
  ]
    .filter(Boolean)
    .join(' ');

  if (BLOCKED_MOBILE_UA.test(ua) || BLOCKED_HINT.test(hint)) {
    return { allowed: false, code: 'FLUTTER_CLIENT_BLOCKED', error: 'Flutter and mobile clients are disabled on this service.' };
  }

  const origin = req.headers.origin;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;

  if (req.method === 'OPTIONS') {
    if (!isOriginAllowed(origin, hostHeader)) {
      return { allowed: false, code: 'ORIGIN_BLOCKED', error: 'Origin is not permitted.' };
    }
    return { allowed: true };
  }

  if (isExemptPath(pathname) || !pathname.startsWith('/api/')) {
    return { allowed: true };
  }

  if (!isOriginAllowed(origin, hostHeader)) {
    return { allowed: false, code: 'ORIGIN_BLOCKED', error: 'Origin is not permitted.' };
  }

  if (!ua || !BROWSER_UA.test(ua)) {
    return { allowed: false, code: 'WEB_BROWSER_REQUIRED', error: 'Only the official web browser client is permitted.' };
  }

  const clientHeader = String(req.headers[WEB_CLIENT_HEADER] || '').trim();
  const hasWebHeader = clientHeader === EXPECTED_WEB_CLIENT_KEY;
  const hasMediaCookie = isSafeBrowserMediaGet(pathname, req.method, req.headers.cookie);

  if (!hasWebHeader && !hasMediaCookie) {
    return { allowed: false, code: 'WEB_CLIENT_REQUIRED', error: 'Missing web application client verification header.' };
  }

  return { allowed: true };
}

const server = createServer(async (req, res) => {
  try {
    const parsedUrl = parse(req.url, true);
    const pathname = parsedUrl.pathname || '/';
    const origin = req.headers.origin;
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;

    // Attach CORS headers before any guard or preflight response so allowed web origins
    // always receive readable JSON errors instead of opaque browser CORS failures.
    if (pathname.startsWith('/api/') || pathname === '/health') {
      applyHttpCorsHeaders(res, origin, hostHeader);
    }

    const guard = checkEdgeClientGuard(req, pathname);
    if (!guard.allowed) {
      res.writeHead(403, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: guard.error, code: guard.code }));
      return;
    }

    if ((pathname.startsWith('/api/') || pathname === '/health') && req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Fast GET /health probe for Render health check, available before Next.js initializes.
    if (pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache',
      });
      const schedulerState = global[Symbol.for('__NIGHTPLANNER_CRON_SCHEDULER__')];
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'night-planner-backend',
          uptime: process.uptime(),
          timestamp: new Date().toISOString(),
          scheduler: schedulerState ? {
            running: Boolean(schedulerState.running),
            cronExpression: schedulerState.cronExpression,
            lastRunAt: schedulerState.lastRunAt ? new Date(schedulerState.lastRunAt).toISOString() : null,
            consecutiveErrors: schedulerState.consecutiveErrors || 0,
          } : 'initializing',
        })
      );
      return;
    }

    if (!nextReady) {
      res.writeHead(503, {
        'Content-Type': 'application/json',
        'Retry-After': '5',
      });
      res.end(JSON.stringify({ error: 'Application is initializing.' }));
      return;
    }
    await handle(req, res, parsedUrl);
  } catch (err) {
    console.error('Error handling request:', err);
    res.statusCode = 500;
    res.end('Internal Server Error');
  }
});

// Attach Socket.IO for instant web tab synchronization (blocking Flutter/disallowed origins)
const io = new SocketIOServer(server, {
  cors: {
    origin: (origin, callback) => {
      if (!origin || isOriginAllowed(origin, null)) {
        return callback(null, true);
      }
      return callback(new Error('Origin not allowed'), false);
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

io.use((socket, nextMiddleware) => {
  const ua = String(socket.handshake.headers['user-agent'] || '');
  const origin = socket.handshake.headers.origin;
  const host = socket.handshake.headers['x-forwarded-host'] || socket.handshake.headers.host;
  const clientAuth = String(socket.handshake.auth?.client || '').trim();
  const bearerToken = String(socket.handshake.auth?.token || '');
  const cookieToken = getSessionTokenFromCookie(socket.handshake.headers.cookie);

  if (BLOCKED_MOBILE_UA.test(ua) || !BROWSER_UA.test(ua)) {
    return nextMiddleware(new Error('Mobile/Flutter clients are disabled.'));
  }
  if (!isOriginAllowed(origin, host)) {
    return nextMiddleware(new Error('Origin not allowed.'));
  }
  const sessionExpiresAt = getWebSessionExpiry(bearerToken || cookieToken);
  const hasValidSession = sessionExpiresAt !== null;
  const localDevelopmentFallback = dev && !process.env.SESSION_SECRET?.trim() && clientAuth === EXPECTED_WEB_CLIENT_KEY;
  if (!hasValidSession && !localDevelopmentFallback) {
    return nextMiddleware(new Error('A valid web session is required.'));
  }
  socket.data.sessionExpiresAt = sessionExpiresAt;
  return nextMiddleware();
});

io.on('connection', (socket) => {
  const sessionExpiresAt = Number(socket.data.sessionExpiresAt);
  if (Number.isFinite(sessionExpiresAt) && sessionExpiresAt > 0) {
    let expiryTimer;
    const disconnectAtExpiry = () => {
      const remainingMs = sessionExpiresAt - Date.now();
      if (remainingMs <= 0) {
        socket.disconnect(true);
        return;
      }
      expiryTimer = setTimeout(disconnectAtExpiry, Math.min(remainingMs, 2_147_000_000));
    };
    disconnectAtExpiry();
    socket.once('disconnect', () => clearTimeout(expiryTimer));
  }

  // When a device pushes updates, broadcast to other connected web clients
  socket.on('sync:push', (data) => {
    socket.broadcast.emit('sync:remote_update', data);
  });

  socket.on('ping', () => {
    socket.emit('pong');
  });
});

server.requestTimeout = 900_000;
server.headersTimeout = 120_000;

server.on('error', (err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

server.listen(port, hostname, () => {
  console.log(`> Sam'Space server listening on http://${hostname}:${port}`);
  console.log(`> Environment: ${process.env.NODE_ENV || 'production'}`);
  if (process.env.CLIENT_URL) {
    console.log(`> CORS & Socket.IO allowed origins: ${process.env.CLIENT_URL}`);
  }
  if (process.env.DATABASE_URL) {
    console.log(`> Database configured (SSL enabled)`);
  } else {
    console.log(`> Running in local JSON database mode (DATABASE_URL not set)`);
  }

  setImmediate(() => {
    app.prepare().then(() => {
      nextReady = true;
      console.log('> Next.js application initialized');
      console.log(`> Background scheduler: node-cron enabled (*/30 * * * * *)`);
    }).catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
  });
});
