import { io, Socket } from 'socket.io-client';
import { getStoredSessionToken, WEB_CLIENT_KEY } from '@/lib/api/apiClient';

let socketInstance: Socket | null = null;

export function getSocket(): Socket | null {
  if (typeof window === 'undefined') return null;
  if (socketInstance) return socketInstance;

  let customApiUrl = '';
  try {
    customApiUrl = (localStorage.getItem('np_custom_api_url') || '').trim();
  } catch {
    // Ignore storage restrictions.
  }

  const cleanUrl = (value: string) => value.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '');
  const serverUrl =
    cleanUrl(process.env.NEXT_PUBLIC_API_URL || '') ||
    cleanUrl(customApiUrl) ||
    window.location.origin;

  let isCrossOrigin = false;
  try {
    isCrossOrigin = new URL(serverUrl, window.location.href).origin !== window.location.origin;
  } catch {
    // Keep same-origin default for malformed URLs.
  }

  try {
    const shouldAutoConnect =
      (typeof navigator === 'undefined' || navigator.onLine) && Boolean(getStoredSessionToken());
    socketInstance = io(serverUrl, {
      transports: ['websocket', 'polling'],
      autoConnect: shouldAutoConnect,
      withCredentials: !isCrossOrigin,
      auth: { client: WEB_CLIENT_KEY, token: getStoredSessionToken() },
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    });

    socketInstance.io.on('reconnect_attempt', () => {
      if (socketInstance) {
        socketInstance.auth = { client: WEB_CLIENT_KEY, token: getStoredSessionToken() };
      }
    });

    socketInstance.on('connect', () => {
      console.log('[Socket.IO] Connected to sync server:', socketInstance?.id);
    });

    socketInstance.on('disconnect', (reason) => {
      console.log('[Socket.IO] Disconnected:', reason);
    });
  } catch (err) {
    console.warn('[Socket.IO] Initialization failed:', err);
  }

  return socketInstance;
}

export function refreshSocketAuthorization(): void {
  const socket = getSocket();
  if (!socket) return;
  socket.auth = { client: WEB_CLIENT_KEY, token: getStoredSessionToken() };
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!socket.connected) socket.connect();
}

export function disconnectSocket(): void {
  if (!socketInstance) return;
  socketInstance.auth = { client: WEB_CLIENT_KEY, token: null };
  socketInstance.disconnect();
}

export function notifySyncUpdate() {
  try {
    const s = getSocket();
    if (s && s.connected) {
      s.emit('sync:push', { timestamp: Date.now() });
    }
  } catch (err) {
    console.warn('[Socket.IO] Failed to emit sync push:', err);
  }
}
