// server.js - Production Node.js server for Render & local deployment
// Features: process.env.PORT, 0.0.0.0 binding, strict web-only CORS/client guard, Socket.IO real-time sync, and fast /health check.

const { createServer } = require('http');
const { parse } = require('url');
const next = require('next');
const { Server: SocketIOServer } = require('socket.io');

const dev = process.env.NODE_ENV !== 'production';
const hostname = '0.0.0.0';
const port = parseInt(process.env.PORT || '3000', 10);

if (!process.env.BOOKS_CRON_SECRET?.trim()) {
  console.warn('[Startup] BOOKS_CRON_SECRET is missing; /api/cron/books requests will be rejected.');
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

function parseAllowedOrigins() {
  const clientUrlEnv = process.env.CLIENT_URL || '';
  if (!clientUrlEnv.trim()) return ['*'];
  return clientUrlEnv
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function isOriginAllowed(origin, hostHeader) {
  const allowed = parseAllowedOrigins();
  if (allowed.includes('*') || !origin) return true;
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  if (allowed.includes(cleanOrigin)) return true;

  const renderUrl = (process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (renderUrl && cleanOrigin === renderUrl) return true;

  if (hostHeader) {
    try {
      if (new URL(cleanOrigin).host.toLowerCase() === String(hostHeader).trim().toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function getCorsOrigin(origin, hostHeader) {
  const allowed = parseAllowedOrigins();
  if (allowed.includes('*')) return origin || '*';
  if (origin && isOriginAllowed(origin, hostHeader)) return origin;
  return allowed[0] || '*';
}

function isExemptPath(pathname) {
  return (
    pathname === '/health' ||
    pathname === '/api/health' ||
    pathname === '/api/telegram/webhook' ||
    pathname.startsWith('/api/cron/')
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

    const guard = checkEdgeClientGuard(req, pathname);
    if (!guard.allowed) {
      res.writeHead(403, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: guard.error, code: guard.code }));
      return;
    }

    // Handle CORS for all API routes and health endpoint
    if (pathname.startsWith('/api/') || pathname === '/health') {
      const allowOrigin = getCorsOrigin(origin, hostHeader);
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-session-token, x-samsspace-client');
      res.setHeader('Access-Control-Allow-Credentials', 'true');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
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
          port: port,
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
  const hasCookie = /\bnp_session=/.test(String(socket.handshake.headers.cookie || ''));

  if (BLOCKED_MOBILE_UA.test(ua) || !BROWSER_UA.test(ua)) {
    return nextMiddleware(new Error('Mobile/Flutter clients are disabled.'));
  }
  if (!isOriginAllowed(origin, host)) {
    return nextMiddleware(new Error('Origin not allowed.'));
  }
  if (clientAuth !== EXPECTED_WEB_CLIENT_KEY && !hasCookie) {
    return nextMiddleware(new Error('Web client verification failed.'));
  }
  return nextMiddleware();
});

io.on('connection', (socket) => {
  // When a device pushes updates, broadcast to other connected web clients
  socket.on('sync:push', (data) => {
    socket.broadcast.emit('sync:remote_update', data);
  });

  socket.on('ping', () => {
    socket.emit('pong');
  });
});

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
      console.log(`> Background scheduler: node-cron enabled (* * * * *)`);
    }).catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
  });
});
